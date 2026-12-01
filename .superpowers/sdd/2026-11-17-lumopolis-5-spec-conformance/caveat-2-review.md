# Caveat 2 review: direction on every line card, and why a building is big

Commits reviewed: b75338c6 (Part A), f5ee0792 (Part B), a71638c5 (`part` wiring). b8377775 ignored.
Read alongside the diff: src/main/world/detectors/{common,ipc,http,mcp,processes}.ts, group.ts (clusterFree, UnionFind, step 4 cap), label.ts (`part`, `endOf`, fallback floors, MAX_FLOORS), compile.ts `externalsOf`, edgeText.ts `edgeItems`, WorldCard.tsx / WorldView.tsx `openPart`, createWorldViewer.ts `openCard` and `onDblClick`, worldGatewayTransport.ts.

## Verdict 1: spec compliance ✅

Everything in the brief is met as written. Finding I1 is a conflict between the brief's own example sentence for "One way" and the binding rule "card text never claims what the code did not record". The coordinator or David should decide on the wording. It is not a deviation from the brief.

### Part A

| # | Requirement | Verdict | Notes |
|---|---|---|---|
| A1 | Compile marks a reverse pair twoWay on both lines, ids kept; proposal and design lines too; an explicit true is kept | ✅ | `markTwoWay` (cardFacts.ts) keeps ids and order. Compile sorts afterwards as before. It runs in compile.ts over built and outside lines, in planOverlay.ts:178 over the whole plan, and in designPatch.ts after each applied patch. `world_propose` goes through `applyDesignPatch`, so agent proposals are covered. An explicit true is kept (`e.twoWay \|\| …`). One exception: removing one line of a pair clears an explicit true on the other line (M5). twoWay is read by nothing except the cards (grep), and the label cache key is the prompt text, so neither labels nor layout change. |
| A2 | One shared `direction(doc, e)` in cardFacts.ts; both ways (with a link back), one way with replies, one way, planned wording; "with replies" decided from the detectors | ✅ | Both cards call `direction()`. The HTML card renders `before + link + after`, and the text card renders `text`, which is the same three strings joined. **The ruling is correct:** ipc.ts files `invoke`/`send`/`sendSync` under one `consume` regex and `handle`/`on` under one `provide` regex, so a request with a reply cannot be told from a push. mcp.ts records only `new McpServer` and `mcpServers` config. processes.ts records spawn/fork/worker/port, with no request/reply pairing. http.ts `OUT` matches only `fetch(`, `axios(`/`axios.x(`, `http(s).get/request(` with a literal URL, and each of those returns the response to its caller. Outside lines get their labels only from `externalsOf` (compile.ts:330, `${bd.kind} ${bd.key}`), and `labelWorld` never sees `ext.edges`, so a model's words cannot produce "with replies". Planned lines never claim replies. See I1 for the "One way" wording. |
| A3 | A "Direction" row near the top of the line card replaces the "(both ways)" suffix; the text card has the same sentence | ✅ | HTML: straight after the "From → To" line, before "What it carries". Text: a `Direction:` section straight after the ends line. The suffix is gone from both, and the e2e route regex is updated. |
| A4 | Optional both-ways flow animation | ✅ (left out, with a reason) | The report says each line of a pair already animates its own packets. ⚠️ Cannot verify the animation from the diff (it is optional). |

### Part B

| # | Requirement | Verdict | Notes |
|---|---|---|---|
| B1 | group.ts records start, density merges, cap folds and the cap (60); carried through compile as an optional Building field; types.ts and validate.ts updated; old docs stay valid | ✅ | `BuildingGrowth` is optional on both `Building` and `GroupBuilding`. compile.ts copies `growth: b.growth`. `fillGrowth` drops a malformed value instead of failing the world. STAGE_CACHE_VERSION is bumped to 6, so a cached grouping without growth is grouped again. **Correctness checks:** clusterFree roots are always family roots or lone files (families attach to their first file, and every merge attaches the smaller root under the larger one), so `stemOf.get(r)` is never missed for a family. The cap's `bUf.attach(b, t)` always hangs the popped building under the live target root. So `bStart[root]` describes the survivor, and `folded` (find over every pre-cap building, minus one) counts chained folds transitively. The facts are deterministic: index-ordered loops, insertion-ordered maps, a seeded heap with total tie-breaks, and a test with `toEqual` on a second run. |
| B2 | A "Why it is this big" note on a big building; rule stated; exact facts; "other" floor count at the floor cap | ✅ | Rule (stated in the report): at least 20 files and at least twice the median, or `folded > 0`. The text matches the brief's example shape. The "other" sentence appears when there are ≥12 floors and the last is named "other". Edge cases are in M3 and M4. |
| B3 | The note reaches both cards through one cardFacts helper | ✅ | `sizeNote()` is used by both cards and placed after "What's inside" in both. |
| B4 | Never claim a reason the grouping did not record | ✅ (with nits) | Each clause maps to a recorded field. Wording nits: "smaller" (M1) and a one-file "name family" (M2). |

### Tests

| Brief item | Verdict | Where |
|---|---|---|
| Compile: a reverse pair is true on both; a single line stays false; an explicit design true is kept | ✅ | worldCompile "a line whose reverse…"; worldDesignPatch "keeps an explicit twoWay true" |
| Direction helper: three cases, planned wording, reverse link in the HTML card | ✅ | worldDirection.test.ts; cards.test "edgeCard states the direction… links the line back" (escaped id and name) |
| Agent card shows the same sentences | ✅ | worldCardText "states the same direction sentence…" |
| group.ts: cap-folded, density-merged, plain; deterministic | ✅ | worldGroup "how a building grew" (folded 1 at cap 9, folded 9 at cap 2 plus a re-run `toEqual`; merged 2; family, folder, process, file, service) |
| Size note: shown or hidden, exact text, old doc loads | ✅ | worldSizeNote.test.ts; worldValidate growth test; cards.test and worldCardText (G05, 2000 files, 12 floors) |
| Existing "(both ways)" assertions updated | ✅ | cards.test, worldCardText, e2e/world-visual.spec.ts. None weakened: each old `toContain('(both ways)')` became an exact Direction sentence plus `not.toContain('(both ways)')`. |
| TDD (each test seen failing first) | ⚠️ Cannot verify from diff | |
| 100% per-file coverage, tsc, eslint, world e2e | ⚠️ Cannot verify from diff | CI "Tests" is green for b75338c6, f5ee0792 and a71638c5 (`gh run list`), but CI enforces the global gate, not 100% per file. |
| ES2020 renderer target | ✅ | No `.at()`. The diff uses `arr[arr.length - 1]`, `??` and `?.` only. |
| XSS | ✅ | `before`, `link`, `after` and `data-edge` are all escaped, and tests cover `e<2>` and `A <b>`. The size note is escaped (`<t>` test). |

### a71638c5 (`part` wiring)

✅ `labelWorld(sub, { ...deps, part: (id) => g.buildings.find((b) => b.id === id) })` resolves from the **full** grouping `g`, not `sub`. label.ts:665 tries `parts` (the sub map) first and falls back to `deps.part`, so an untouched end gets its grouping name and members.
- **Consistent with a full compile:** a full compile's line-only batch also takes names from the grouping (label.ts:607), so the prompt, and therefore the cache key, has the same shape in both paths.
- **The test is meaningful:** an incremental compile of `src/renderer/view.ts`, where the building batch leaves out RENDERER→VIEW. It asserts exactly one line-only prompt, that RENDERER appears by name with its file (`from "renderer" files: "src/renderer/index.ts"`), and that the id form is absent. Without the hook, `endOf` falls back to `{ name: id }`, so the assertion would fail.
- **Gap:** only the `from` end is exercised. That is acceptable, since `endOf` is symmetric.

## Verdict 2: code quality

**Counts: Critical 0 · Important 1 · Minor 7**

### Critical

None.

### Important

**I1. "One way: … never reaches back" claims something the detectors cannot see.** The claim is false on Termpolis's own Renderer→Main line.
- **Where:** src/shared/world/cardFacts.ts:104
- **Why it is wrong:**
  - The sentence says the target never contacts the source. The detectors only record the lack of a detected line back, and several kinds can never produce one:
    - ipc.ts has no pattern for main→renderer pushes. `webContents.send` and `ipcRenderer.on` are not matched at all.
    - processes.ts records no `process.send`, `parentPort.postMessage` or `child.on('message')` going back up.
    - `invoke`/`handle` returns a reply that the card cannot see.
  - This is the case the brief rules out under "Do not guess. If a kind cannot tell a request from a push…": a kind that cannot see the way back should not be used to claim there is none.
- **Failure scenario:**
  1. Open Termpolis's own world.
  2. Click the Renderer/Preload→Main ipc line. src/main/index.ts:894, :970, :984, :1275 and :1333 all call `mainWindow.webContents.send(…)`, and the ipc detector records none of them.
  3. The card says "One way: only Renderer starts it; Main never reaches back." Main streams `terminal:data` to the renderer constantly, so the sentence is false.
  4. The same happens on every fork/worker line whose child posts results back.
  - The unit tests encode this exact sentence on a line labelled `ipc <pty:data>`, which in this app is a main→renderer stream.
- **Why it is not a deviation:** the brief's own example for "One way" is this sentence, so the implementer followed the example. It contradicts the binding constraint, so the coordinator or David has to pick the wording.
- **Suggested fix:** keep the case and say only what the scan shows. For example: "One way: Renderer reaches Main; the code shows no line from Main back to Renderer." Update the matching tests (worldDirection, cards, worldCardText).

### Minor

**M1. "smaller group(s) were folded in" can be false.**
- **Where:** cardFacts.ts:143, with the cause in group.ts step 4 (around lines 690–737).
- **Why:** the cap pops the lowest *weighted key*, not the fewest files:
  - a cohesive building's size is doubled (`COHESIVE_WEIGHT = 2`);
  - a fixed process or service building sits above every plain key and takes plain buildings only when no plain neighbour is left.
- **Failure scenario:** a plain 30-file building is folded into its densest neighbour, a cohesive 16-file family (key 32 > 30). The card then reads "…and 1 smaller group was folded in…" when the folded group was nearly twice the size of what it started as.
- **Fix:** say "N other groups were folded in". Alternatively, have group.ts record whether each folded group really was smaller.

**M2. A one-file family is reported as a "name family", and a lone file counts as a "dense cluster".**
- **Where:** group.ts:624 and :642; group.ts:650–651.
- **Why:** `stemOf` is set for every family root, including a family with one member. The repo's own test expects `src/solo/only.ts` to be `{ start: 'family', seed: 'only' }`. Its note would read "It started as the src/solo folder's name family "only"", while `src/m/a1.ts` (empty stem) reads "the single file". Also, `merged` counts a lone file that density pulled in as "1 dense cluster merged into it".
- **Fix:** record `start: 'file'` when the family has one member. Optionally say "N files or clusters" instead.

**M3. The size rule can never fire on size alone in a project with 1 or 2 buildings.**
- **Where:** cardFacts.ts:138
- **Why:** the median includes the building itself. With two buildings of a and b files, a ≥ 2·(a+b)/2 needs b ≤ 0. With one building, n ≥ 2n never holds.
- **Failure scenario:** a two-building project with 500 files and 3 files shows no note on the 500-file building. The rule is internally consistent and was stated in the report, but it misses the most obvious oversized building.
- **Fix:** take the median of the *other* buildings. The test that checks the rule exactly at 2× the median is also missing (only the 20-file floor boundary is tested); add one.

**M4. "Double-click to see its floors." is not always actionable.**
- **Where:** cardFacts.ts:148
- **Why:** createWorldViewer.ts:474–475 returns at once when `r3` is null. In the flat 2D map (map2d, or no WebGL) a double-click does nothing, and the agent text card tells an agent to double-click.
- **Fix:** leave the sentence out when `floors.length` already appears under "What's inside" in the text card. Or use neutral wording such as "Its floors are listed under What's inside; in 3D, double-click it to open them." Either way, keep one shared helper.

**M5. Removing one line of a design pair clears an agent's explicit `twoWay: true` on the other line.**
- **Where:** designPatch.ts:198–199
- **Why:** this departs from "an explicit twoWay true written by an agent is kept". The report admits it: once stored, an explicit true and a derived true look the same.
- **Failure scenario:** an agent adds A→B with `twoWay: true`, later adds B→A, then removes B→A. A→B now reads "One way (planned)" against the agent's explicit statement.
- **Fix:** store the agent's intent separately (for example `twoWayStated: true` on the edge, optional and validated), and derive `twoWay` as stated OR reverse-present. Or accept the trade-off and note it in the brief's edge matrix.

**M6. The `world_propose` tool description never mentions `twoWay`.**
- **Where:** worldGatewayTransport.ts:110
- **Why:** only `DESIGN_PROTOCOL`, the designer's own prompt, documents the new addEdge field. An outside agent using the gateway tool cannot learn it, although the parser accepts it. Adding the reverse line still works, so the impact is small. The tool-description budget is tight (memory note), so a few words at most.
- **Fix:** add a few words, e.g. `addEdge (twoWay:true when both start exchanges)`, or leave it and document the gap.

**M7. A process building's note gives no reason.**
- **Where:** group.ts (step 2 ownership) and cardFacts.ts STARTS.process
- **Why:** process buildings grow mostly by owning files reachable only from the entry, plus a folder process owning the rest of its folder (group.ts around lines 530–560). That growth is not recorded. A 300-file main building's "Why it is this big" reads "300 files. It started as the entry of the "main" process." This is true, but explains nothing. It is not a false claim, so B4 holds.
- **Fix (follow-up):** record an `owned` count in step 2 ("…and 260 files reached only from it joined it") and render it like the other clauses.

### Notes (no action needed)

- **`FLOOR_CAP` mirrors label.ts `MAX_FLOORS`:** shared code cannot import main. The G05 test ties the two together indirectly: it expects `toHaveLength(12)` on the fallback floors, so drift in either constant fails that test.
- **Model-labelled floors:** a model can return 12 floors with the 12th named "other". The note then says "Its "other" floor holds K files" with the model's K. That is true of the floor, so it is acceptable.
- **A planned line whose reverse is built and so not redrawn:** it says "Both ways (planned)" with no link, even though the built reverse line exists. Linking to it would be a small extra.
- **Old docs:** direction comes from `reverseOf` at render time, not from the stored flag. A world stored before this change already shows "Both ways" correctly without a recompile.
- **Plan lines and the shared `linesOf`:** a plan line pairs only within its own proposal (`linesOf`). This is correct, and `reverseId` targets that proposal's edge id. The link goes through the existing `openPart` → `openCard` path, the same as the pre-existing `edgeLink`. ⚠️ Cannot verify from the diff how `select()` behaves on a proposal edge while its layer is hidden. That behaviour predates this change.
