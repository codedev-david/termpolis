# Caveat 1 re-review of fix round 1 (b8377775)

Read-only review of the diff 7137e4d3..b8377775. I did not run the tests or measure coverage; CI success is taken from the report.

## Verdicts

- **I1: ADDRESSED.**
  - Line batches now have their own budget: `LINE_BATCH_EXCERPT_BUDGET = 14_000`, `LINE_EXCERPT_CHARS = 700` (label.ts, near `LINES_PER_BATCH`).
  - `collectLineExcerpts` takes excerpts in rounds. It takes every line's first excerpt, then every line's second, and returns `core`, the size of the first round.
  - `fitWith(FULL_FIT, core)` drops second excerpts only. A batch still over the cap is asked in halves.
  - The test "I1: ... keeps every line its own excerpts" is in worldLabel.test.ts.
- **I2: ADDRESSED.**
  - `counts()` in `labelBatch` caches a reply only when it described at least one of its own parts.
  - A cache hit goes through the same `counts()` check.
  - `secondChance` now works from `r.edges` and `r.buildings`, whatever the source of the reply (model or cache).
  - `secondChance` returns the left-out buildings and lines as smaller batches, which have different prompts and so different cache keys. Cached batches are not re-asked.
  - A reply that describes nothing is not cached, so its parts are asked again. This costs more calls; see N2 and N3.
- **M1: ADDRESSED.**
  - `Pass.sent` holds the cache key of every prompt sent in the pass.
  - A second-chance batch whose key was already sent is skipped (`second && pass.sent.has(key)`, counted in `pass.repeats`).
  - The "asked third time" case is gone. The log's batch count subtracts `repeats`.
- **M2: ADDRESSED.**
  - `noModel(pass)` is `!reached && quick >= NO_MODEL_STRIKES (2)`.
  - It stops `labelWithRetry`, stops new batches (they return `failed: 'later'` before sending), and empties the second-chance list.
  - A timeout also sets `reached`, so a slow model does not trip it.
  - With concurrency 4, up to 4 calls can be in flight when the strike count is reached. That is bounded.
- **M5: label.ts side COMPLETE; compile.ts NOT wired (the live incremental re-label is still unfixed).**
  - label.ts has `LabelDeps.part?: (id) => BatchEnd | undefined`.
  - `partOf = parts?.get(id) ?? deps.part?.(id)` feeds `endOf` and `lineCandidates` (so importer scans read the untouched end's files).
  - The test "M5 ... through deps.part" covers it, including an unknown id falling back to the id.
  - Until compile.ts passes `part`, the verdict for the real incremental path is NOT ADDRESSED.
  - **The one-line change in compile.ts**, `labelAll`, the call at about line 266:
    ```ts
    const fresh = await labelWorld(sub, { ...deps, part: (id) => g.buildings.find((b) => b.id === id) })
    ```
    The line-267 call, `labelWorld(g, { ...deps, llm: null })`, needs nothing. `GroupBuilding` already has `name` and `members`, which fit `BatchEnd`.
    For large maps you could build `const all = new Map(g.buildings.map((b) => [b.id, b]))` once and use `part: (id) => all.get(id)`.
- **M6: ADDRESSED.**
  - After `fitWith(SHORT_FIT, 0)`, `fitted.over` is checked. If it is still over, the code does a `console.warn` naming the ids and returns without sending.
  - `maxPromptChars` is injectable, so the test can force that branch.
  - Tests: "part still over the cap ... is not sent", "single line ... listed short", and "true worst case fits" (every name at its longest, lone-surrogate characters).

## Binding constraints

- **Every prompt fits MAX_PROMPT_CHARS:** holds. Either the batch fits, or it is asked in halves, or it is refused with a warning.
- **Every line keeps at least one excerpt of its own when it has one:** holds for line batches of 2 or more lines, down to a single line. A single line goes through SHORT_FIT with keep 0; see N1.
- **Cost stays bounded:** holds.
  - Cached batches are not re-asked.
  - There is one second-chance round per pass, and no loop.
  - `sent` stops duplicate prompts.
- **A timeout is not retried in the same pass:** holds. `'timeout'` became `'later'`, which is returned without retry and gets no second chance. `labelHalves` stops after a `'later'` half.
- **100% coverage:** I could not verify it. There are tests for the new branches: warn path, noModel, repeats, `deps.part`, and the core and halves paths. CI is reported green. Confirm the coverage number in the CI log.
- **No test weakened:** the changes in worldLabel.test.ts adapt assertions to the new semantics (the empty-reply call count, the no-model call count 6 to 2) and add tests. I saw no assertion removed without a stricter or equivalent replacement.

## The two worldCompile.test.ts changes

- **quick `null` to `'{}'` (two tests): no regression hidden.**
  - A `null` that returns at once now counts as no model reachable, so the pass stops (M2). The other districts would stop being asked, which changes what the test exercises.
  - `'{}'` keeps the original intent: "other districts describe nothing".
  - The test comment says so. The assertions that follow (the main district's labels and the glossary filter) are unchanged.
- **call count 3 to 8: no regression hidden, and it follows the I2 design.**
  - `'{}'` is now uncached and its parts get the second chance. That is 3 district batches plus 5 smaller batches.
  - 8 is deterministic and also holds for the second compile, because `'{}'` is never cached.
  - The `[]` (no changed files) case still asserts 0 calls.
  - It does show the cost of I2: a model that answers `'{}'` costs 8 calls per compile where it cost 3 (see N3).

## New findings in the fix diff

No Critical or Important findings. Three Minor:

- **N1 (Minor).** `fitWith(SHORT_FIT, 0)` for a single line may pop that line's only excerpt and still send it. That breaks the "keep an excerpt" rule in theory. It is unreachable with the 700-character cap. Safer: for a line batch, use `keep = core` and refuse when still over.
- **N2 (Minor).** `counts()` requires a described building or line. A reply that carries only glossary or district fields is no longer cached, so it is re-asked every compile (bounded: one extra call per batch).
- **N3 (Minor).** A model that keeps answering `'{}'` or skipping the same parts is re-asked for them on every compile, because that reply is never cached. Each pass is bounded and has no loop, but the cost is repeated.
