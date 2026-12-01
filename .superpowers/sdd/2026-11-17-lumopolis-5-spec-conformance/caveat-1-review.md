# Caveat 1 review: every building and every line gets a description

**Commit under review:** 7137e4d3 (diff 5ddcc745..7137e4d3: label.ts, labelPrompt.ts, worldLabel.test.ts)
**Reviewer:** task reviewer, read-only. Date: 2026-11-18.

**What I checked and how:**
- I read the brief, the report and the full diff, plus the current label.ts, labelPrompt.ts, compile.ts (`labelAll`, progress), group.ts (`slug`, `edgeId`) and vitest.config.ts.
- I ran two throwaway scripts in the scratchpad against a copy of labelPrompt.ts to measure prompt sizes. Nothing in the repo was edited or built.
- `gh run view 44455773821`: Tests workflow, headSha 7137e4d3, conclusion **success**.

## Verdict 1: Spec compliance: ❌ (one sub-requirement fails; everything else ✅)

| Item | Verdict | Evidence |
|---|---|---|
| R1. Lines past the building batches go into line-only batches | ✅ | label.ts:547-574. Each building still gets `ranked(id).slice(0, 4)`, and the rest go into batches of `LINES_PER_BATCH = 10`, planned after every building batch. |
| R1. Bounded N, "so the prompt stays well under the cap" | ❌ | N = 10 is in range, but the prompt does not stay well under the cap. I measured a realistic 10-line boundary batch with its 20 excerpts (2 × 1,200 chars per line) at **31.7k to 32.9k** command chars before trimming, against a 28k cap. The fit loop then drops excerpts from the end, so 16 or 17 of 20 survive and the last 1 or 2 lines have no excerpt of their own. The comment at label.ts:76-77 ("stay well under MAX_PROMPT_CHARS") is wrong. See Important I1. |
| R1. Endpoints' names and members, `via`, boundary excerpts | ✅ | labelPrompt.ts:118-122 prints `from`/`to` lines with name and files. label.ts:494-509 adds `via` boundaries as excerpts, or for an import line the importing file and the to part's first file. |
| R1. Reuse `buildLabelPrompt`/`LabelBatch`; bump the version only if the prompt text changes | ✅ | Minimal extension: optional `BatchEdge.ends`, a `PromptFit` defaulting to `FULL_FIT`, and one `(none: …)` line shown only when there are 0 buildings and >0 edges. Building prompts under `FULL_FIT` are byte-identical (12/12/8/200 matches the old constants, and the old `.map(meta)` callers are gone, with none left anywhere in src), so not bumping `world-label-v4` is correct. New prompt shapes hash to new keys anyway. |
| R1. Same pool / concurrency / retry / cache paths | ✅ | label.ts:766-767. Line batches are part of `plan` and go through `labelWithRetry` and `labelBatch`, so cache, token and timeout handling are unchanged. |
| R1. Building batches' lines chosen as today | ✅ | Same `rank` and `localeCompare` sort with `slice(0, EDGES_PER_BUILDING)`. The test at worldLabel.test.ts (fan(29)) pins a's 4 lines. |
| R2. A building's prompt always fits | ✅ | label.ts:628-635: drop excerpts, then halve, then `SHORT_FIT` for one part with its excerpts restored. My measured worst case for one building with 4 lines under `SHORT_FIT` with no excerpts, using 3,000 files, 60 boundaries, 60 via each, 500-char fields and 200-char ids: **10,187** with quotes or backslashes, **14,027** with lone surrogates (7 command chars each, the true per-character worst). Both fit 28k. Ids are `[a-z0-9-]` slugs (group.ts:103) and `meta` caps them at 200, so they cannot inflate. |
| R2. Never-asked path removed; halves kept | ✅ | `return out` for a single oversize building is gone. `labelHalves` is kept for multi-building batches and extended to line batches. |
| R3. Second chance for 'retry' only, smaller batches, not for 'timeout' | ✅ | label.ts:721-739 and 767-769. It runs once, there is no loop, and it goes through `labelBatch` (cache-first). A timeout is excluded by `r.failed !== 'retry'`. (Minor M1: a half that already failed twice can be asked a third time unchanged.) |
| R3. One `[world label]` log line with counts | ✅ | label.ts:771-775 (console.info). (Minor M4: on incremental compiles it covers only the sub-grouping.) |
| R4. One run per project | ✅ | Still one `labelWorld` per compile. The incremental path's second call has `llm: null` and returns before planning. |
| R4. Cached batches never re-asked | ✅ | Every call (first pass, retry, halves, second chance) checks `deps.cache` first. The test "line batch failing twice…" proves the second run asks only the uncached parent (2 calls). |
| R4. Incremental asks only lines touching changed buildings | ✅ | compile.ts:261-265: `sub.edges = g.edges.filter(touches)`. `owned` partitions by owner and skips both-ends-outside lines. Tested with a ghost line. |
| R4. Tokens follow the `LABEL_NO_MODEL_MS` rule | ✅ | label.ts token line unchanged. Second-chance tokens merge via `merge`. |
| R5. Progress counts line batches if there is a count | ✅ (N/A) | compile.ts:593-596 reports stage-level `labelling` 65 then `layout` 85. The renderer holds `{stage, pct}` (WorldView.tsx:124). There is no per-batch count to fix. |
| Test: >4 lines all described, line batches of ≤ N | ✅ | fan(29): batches of 10/10/5, 13 calls, all 29 described. |
| Test: both-ends-outside line still not asked | ✅ | ghost1→ghost2 test. It goes through `labelWorld` directly, not `labelAll`, which is acceptable because ownership lives in `planBatches`. |
| Test: 3,000-path building asked, ≤ cap, "and M more" | ✅ | Asserts ≤ cap and `(+2997 more)`. The `(+M more)` marker is kept instead of "and M more files", which the brief offered only as an example; this is documented and keeps the bytes identical. The count is honest: `items.length - n` with exactly `n` listed. |
| Test: second chance per building; timeout not | ✅ | ['e','a b c','a b c','a','b','c'], and the slow variant gives ['e','a b c']. |
| Test: cached line batches not re-asked; tokens | ✅ | As in R4. |
| Test: existing call counts updated without weakening | ✅ (see M3) | 4→6 is d1's [a, b] each asked alone; d2 [c] is a single building, so it gets no second chance. The I1 test still pins exactly 4 "batch retried" warns. The two I2 / EDGES_PER_BUILDING rewrites are the intended behaviour change. |
| Done: 100% coverage, no exclusions | ✅ | vitest.config.ts:163 gates `src/main/world/**` at 100/100/100/100 and was not touched by the commit. There are no `istanbul`/`v8 ignore` comments in either file, and CI (which carries the Windows coverage gate) is green on 7137e4d3. |
| Done: tsc, eslint, world e2e | ⚠️ Cannot verify from diff | The report says clean and 37 passed. CI's overall conclusion is success. |

## Verdict 2: Code quality

**Counts:** Critical 0, Important 2, Minor 7.

### Critical
None.

### Important

**I1. A 10-line batch overflows the cap with its own excerpts, so the last lines of every boundary-line batch lose their evidence.** label.ts:76-78, label.ts:503-508 (`share = BATCH_EXCERPT_BUDGET / edges.length`), fit loop label.ts:615-624.
- **Why it happens:** `BATCH_EXCERPT_BUDGET` (24,000) was sized for building batches. A line batch gives each line 2,400 chars (2 × 1,200). The listing for 10 lines with ends and via is about 6.7k, and the fixed text is about 2k. I measured 31.7k to 32.9k command chars before trimming.
- **Failure scenario:** On the first full compile of the Termpolis map, a district's leftover boundary lines `L1..L10` each read 2 distinct `file:line` excerpts. `fitWith` pops excerpts from the end until it fits: 16 or 17 of 20 survive, so `L9` and `L10` are listed with no excerpt of their own.
  - The model either leaves them out ("Leave out only a field that no excerpt supports") or cites an unrelated excerpt, which the validator accepts because it only checks that the label exists.
  - Either way the reply is cached because it accepted other fields (label.ts:666), so `L9` and `L10` stay undescribed or badly evidenced until those files change.
  - This happens on every full line batch of boundary lines, not by chance. It also contradicts the brief's "N … so the prompt stays well under the cap" and the comment at label.ts:76-77.
- **Fix:** Give line batches their own smaller excerpt budget, sized so the whole batch fits with headroom. For example `LINE_BATCH_EXCERPT_BUDGET ≈ 14_000` (1,400 per line) with `MAX_EXCERPTS_PER_LINE = 2` at ≤ 700 chars each, or 1 excerpt per line. Alternatively, when trimming, drop each line's second excerpt round-robin before any line's first. Add a test with 10 boundary lines of 2 × 1,200-char excerpts that asserts every line keeps at least one excerpt, and correct the comment.

**I2. A reply that parses but skips lines is cached and never asked again, so with 10 lines per call the holes are permanent.** label.ts:664-671 together with `secondChance` at label.ts:721-723.
- **Why it happens:** The second chance only fires on `failed === 'retry'`. A reply that describes 3 of 10 lines returns `accepted > 0`, gets written to the cache, and on every later pass the cache hit returns the same 3. The other 7 lines are never asked again.
- **Why it is likely:** label.ts's own comment on `BUILDINGS_PER_BATCH` records that "a model asked about seven parts answered for two". Line batches now ask about 10 parts per call, with up to 20 excerpts.
- **Failure scenario:** The filming run's log reads `left undescribed: 0 of 60 buildings, 140 of 600 lines (0 batches asked a second time)`. Recompiling does not change it, because every partial reply is a cache hit.
- **Scope:** The brief limited requirement 3 to 'retry' failures, so this is not a brief violation. It is the main remaining threat to Spec Goal 2 ("every … connection"), and the new code makes it much more likely.
- **⚠️ Cannot verify from diff:** how real models behave. All tests use a fake LLM that answers every id.
- **Fix:** In `secondChance`, also collect the lines (and buildings) still bare after a batch that answered, and ask them once in smaller batches (half the line batch). Those prompts differ from the parent's, so they cache independently and "cached batches are never re-asked" still holds. Alternatively, cache a reply only when it covers at least, say, half of the listed parts.

### Minor

**M1. The second chance can re-ask a half that already failed twice, unchanged, as a third identical call.** label.ts:725-738.
- **Why:** `secondChance` checks the *parent's* size (`p.buildings.length < 2`, `p.edges.length < 2`), not the size of the batch that actually failed. When a parent was split by `labelHalves`, the failing half is rebuilt identically by `subPlan(p, [c], false)`, or by `{...p, edges: left}` with `size = ceil(n/2)`. Same prompt, same key, third ask.
- **Evidence:** The test at worldLabel.test.ts:1533 asserts exactly this: `['a b', 'c', 'c', 'c']`.
- **Why it matters:** It contradicts the report's rule that "a batch of one building or one line is not asked a third time". The cost is bounded at one extra call per such half per pass.
- **Fix:** Either accept it and fix the report and comment, or have `labelHalves` tag the result with the size it actually failed at and skip the second chance when it cannot get smaller.

**M2. With no agent installed, quick-refusal calls multiply.** label.ts:766-769.
- Every first-round batch failing in under `LABEL_NO_MODEL_MS` (ENOENT, a refusal) is still retried, and then every building and half line batch is asked again. On the Termpolis map that is about 2 × 71 + 60 + about 100 ≈ 300 spawn or IPC attempts per compile, where 1.54-era code made about 40.
- Tokens stay 0, so the cost rule holds, but each attempt can be a process spawn on a monitored endpoint.
- **Fix:** Skip the second chance when every first-pass failure reached no model (took ≤ `LABEL_NO_MODEL_MS`): no model is reachable, and smaller batches will not change that.

**M3. "The retry is once" (round 3 E) no longer pins retry-once on its own.** worldLabel.test.ts:358-361.
- With the new count of 6, a regression that retried each batch twice and dropped the second chance would also make 6 calls (3 + 3). Only round 5 I1's warn count (4) still catches that.
- **Fix:** Assert the per-call building lists in round 3 E (sorted: `['a b','a b','a','b','c','c']`), as the new caveat tests do.

**M4. The coverage log line describes only the sub-grouping on incremental compiles.** label.ts:771-775 with compile.ts:261-266.
- `labelAll` calls `labelWorld(sub, …)`, so a re-label logs, for example, `0 of 2 buildings, 0 of 9 lines`. That reads like map coverage but is not.
- **Fix:** Pass a scope tag (`full` / `incremental`) into the line, or log once from compile.ts after merging the previous labels.

**M5. On incremental re-labels, line batches name the untouched end by its id only.** label.ts:511-514 (`endOf`) with `parts` built from the sub-grouping at label.ts:557.
- A line from a touched building to an untouched one was described in the full run with both ends' names and files. Each incremental compile now re-describes it with `to "b-src-…"` and no files, and overwrites the better label (compile.ts:281).
- The same thing already happened for building-batch lines, but line batches widen it to every touching line.
- **Fix:** Let `labelAll` pass the full grouping's parts, for example an optional `LabelDeps.parts` or a field on the sub-grouping, so `endOf` can list the untouched end.

**M6. `SHORT_FIT` is sent without checking that it fits, and the "at its worst" test is not the worst case.** label.ts:632-636; worldLabel.test.ts:1448-1478.
- After `fitWith(SHORT_FIT)` the code never looks at `fitted.over`.
- The test's ids are plain `x`, and quotes cost 4 command chars where a lone surrogate costs 7.
- My measurement shows the real worst (14,027) still fits, so this is not reachable today. But nothing at runtime or in tests would catch a future change, for example `EDGES_PER_BUILDING` raised to 8, a longer instruction text, or a wider `MAX_META_CHARS`.
- **Fix:** If `fitted.over` is still true after `SHORT_FIT`, `console.warn` and drop lines past the first, or throw in tests. Add a lone-surrogate (`'\uD800'`) variant to the worst-case test.

**M7. Smaller items:**
- **(a)** Line batches still ask for `"district": {name, subtitle}`, which `named = false` throws away (labelPrompt.ts:130). That spends output tokens on about 51 calls per full run. A short line such as "omit district" in the line-only branch would save them, but it would be new prompt text; buildings' prompts would be untouched.
- **(b)** `importerOf` (label.ts:477-490) re-reads up to 12 head excerpts per import line, with no memo across lines of the same from part. On about 500 lines that is thousands of redundant reads. Memoise per batch, for example a `Map<file, text>`.
- **(c)** Pre-existing, but now load-bearing for "every line": `meta(e.id)` caps ids at 200 chars (labelPrompt.ts:121). An edge id over 200 chars, possible when both building slugs are about 99 chars or more, is truncated in the prompt, so `own(reply.edges, e.id)` never matches and the line can never be described. Print ids uncapped (they are slugs) or fall back to a short alias.

## Answers to the specific questions

- **Line-only prompt describes each line, and the id mapping merges back:**
  - **Mapping: yes.** The reply is looked up by `e.id = edgeId(e)` (label.ts:811-817), the same key `labelWorld` seeds and `merge` writes. Edges are partitioned by owner, so no line is in two batches and nothing overwrites anything.
  - **Prompt: mostly yes.** The `(none: …)` line and `from`/`to` lines say what each line is.
  - **⚠️ Cannot verify from diff** whether a real model answers all 10 (I2), and the last lines lose their excerpts (I1).
- **Shortening rule guaranteed to fit, "M more" honest:**
  - **Fit: yes, in practice.** Measured worst 14,027 against 28,000, because ids are capped slugs. It is not enforced at runtime (M6).
  - **Count: honest.** `(+M more)` is `items.length - shown` for files, boundaries, via and end files. Truncated paths are cut to 80 chars with no ellipsis, which is cosmetic.
- **Second chance re-asking cached or timed-out batches, and looping:**
  - **Cached:** never asked; every path is cache-first.
  - **Timed out:** never re-asked, including a half that timed out (`labelHalves` returns 'timeout').
  - **Looping:** no; a single non-recursive pass.
  - **One wrinkle:** an identical third ask of an already-split half (M1).
- **Determinism:** the plan order is fixed (building batches in district order, then line batches), `pool` keeps index order, the second chance is built and merged in plan order, excerpt reads are sequential, and the glossary is first-wins. Deterministic. The `localeCompare` sort predates this change.
- **4→6 call counts:** justified (d1's two buildings each asked alone, d2 is single). No regression is hidden today, but round 3 E alone would no longer catch a retry-twice regression (M3).
- **`LABEL_PROMPT_VERSION`:** correctly left at `world-label-v4`. Existing prompts are byte-identical under `FULL_FIT`, and new prompt shapes get new SHA keys, so no stale reply can match.
- **Prompt injection:** new strings (end names, end files) go through `meta` (JSON-quoted, control chars stripped). Importer text is only `includes`-scanned and otherwise reaches the model inside the existing fenced DATA block. No new injection surface.
