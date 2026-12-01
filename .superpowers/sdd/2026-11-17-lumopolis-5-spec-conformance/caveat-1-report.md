# Caveat 1 report: every building and every line gets a description

**Status:** DONE (CI green)
**Commit:** 7137e4d3 `lumopolis: every building and every line is asked for a description, and a batch that fails twice gets a second chance`

## What changed

### src/main/world/labelPrompt.ts
- `buildLabelPrompt(batch, fit = FULL_FIT)` now takes a `PromptFit`. It sets how many files and boundaries are listed per building (`list`), identifiers per line (`via`), files per end of a line (`ends`), and the characters per name, path or reference (`chars`). Ids are never shortened, because replies are matched by them.
  - `FULL_FIT` is `{ list: 12, via: 8, ends: 4, chars: 200 }`, today's listing. Its output is byte-identical to before, so `LABEL_PROMPT_VERSION` stays `world-label-v4` and every existing cache entry stays valid.
  - `SHORT_FIT` is `{ list: 3, via: 2, ends: 1, chars: 80 }`.
- `BatchEdge` gains an optional `ends: { from, to }`, each a `BatchEnd { name, members }`. A line-only batch prints `from "<name>" files: ...` and `to "<name>" files: ...` under each line. An end outside an incremental grouping prints its id with no files.
- A batch with no buildings prints `(none: this batch describes only the edges below; each lists what its two ends are)` under BUILDINGS. Only line-only batches print this, so building prompts are unchanged.

### src/main/world/label.ts

**Line-only batches.**
- `planBatches` still gives each building batch its buildings' 4 best lines (ranked as before, so those prompts and caches do not change).
- Each district's remaining owned lines then go into line-only batches of `LINES_PER_BATCH = 10`, planned after every building batch.
- They run through the same `pool` (`LABEL_CONCURRENCY`), `labelWithRetry`, cache and token paths as building batches.
- Ownership is unchanged: a line whose two ends are both outside the grouping is still not asked.

**Line excerpts** (`collectLineExcerpts`). Up to 2 per line, each ref at most once per batch, with an equal share of `BATCH_EXCERPT_BUDGET` per line:
- A boundary line uses its via boundaries (`file:line`).
- An import line uses the file that imports, then the to part's first file.
  - The importing file is the first of the from part's sorted files (up to 12) whose head names one of the to part's file stems as a path's last segment (`/stem'`, `/stem"`, `/stem.`, `` /stem` ``). An `index` file is named by its folder.
  - If no file matches, the from part's first file is used.

**No building is too big to describe.**
- `labelBatch` drops excerpts from the end until the prompt fits, as today.
- If it still does not fit with no excerpts:
  - A batch of several buildings (or several lines) is split in halves, as today.
  - A single building or single line is listed with `SHORT_FIT`, starting again from all its excerpts, and is always sent.
- The never-asked path is gone. A test proves a single building at its worst still fits: every field at its longest and all quotes, 3,000 files, 60 boundaries, 4 lines of 60 identifiers each, 1,200-character excerpts.

**Second chance** (`secondChance`, after the whole pool):
- It applies to each batch whose result is still `failed: 'retry'` after its retry.
  - For a building batch, each building its reply did not describe gets its own batch, carrying the lines it owns that are still undescribed. The district name counts only from the batch's first building.
  - For a line-only batch, its undescribed lines are asked half the batch at a time.
- A batch of one building or one line is not asked a third time, since it cannot get smaller.
- `'timeout'` batches are not re-asked; they wait for the next compile, as today.
- Second-chance batches run once each, through the pool and the cache.

**Log.** After every LLM run, one line: `[world label] left undescribed: X of Y buildings, Z of W lines (K batches asked a second time)`. "Undescribed" means no how and no why claim. It goes to `console.info`, so the existing `console.warn` "batch retried" lines are unchanged.

**Districts.** A line-only batch never sets its district's name (`applyReply(..., named = false)`).

### Requirement 5 (progress)
compile.ts reports one `progress('labelling', 65)` before `labelWorld` and `'layout'` at 85 after it. There is no per-batch count, so the pane never shows labelling at 100% while lines are still being asked. No change was needed.

### Cost (requirement 4)
- There is still one labelling run per compile, and cached batches are answered from the cache, second-chance ones included. A test runs the same world twice and shows only the batch that never answered is asked again.
- Tokens follow the `LABEL_NO_MODEL_MS` rule unchanged.
- An incremental re-label (compile.ts `labelAll`) builds a sub-grouping of the touched buildings and the lines touching them. Only those lines are owned, so only they reach line batches.
- Extra cost on a full first run is about one call per 10 undescribed lines. On the Termpolis map (about 510 of 600 lines not carried by building batches), that is about 51 extra calls, once, then cached.

## Decisions
- **N = 10** lines per line-only batch. In the middle of the brief's 8 to 12. Ten lines with ends, identifiers and two excerpts each stay well under the cap. A batch that does not fit is split in halves (tested).
- **Shortening rule:** first drop excerpts (as today); then halve multi-part batches (as today); then list a single part with `SHORT_FIT` (3 files and boundaries, 2 identifiers, 1 file per end, 80 characters per string), with its excerpts back.
- **"and M more" wording:** I kept the existing `(+M more)` marker (for example `(+2997 more)`), so existing prompts and caches stay byte-identical.
- **No third ask** for a one-building or one-line batch that failed twice.
- **Second-chance building batches skip lines already described**, including a building's lines when that building's own description failed but a line was described elsewhere.

## Test evidence (TDD)
New describe block in tests/electron/worldLabel.test.ts, "every building and every line is described (caveat 1)", 10 tests. All 10 were written first and failed for the right reason against the old code: no line batches, no second chance, and the heavy building never asked. They cover:
- 29 lines from one building: a's batch keeps the same 4 lines; line batches of 10, 10 and 5; all 29 described; 13 calls; the log line.
- Line-only prompt content: ends with names and files, identifiers, the boundary excerpt, the importing file found at a non-first member, the "(none: ..." line, and the district name left alone.
- The importer fallback, an end outside the grouping, a root `index.ts`, a read that throws, and a repeated ref excerpted once.
- A line with both ends outside an incremental grouping is not asked, even with leftovers present.
- A building with 3,000 long quoted paths is asked: prompt ≤ `MAX_PROMPT_CHARS`, `(+2997 more)`, described, and cached on the next pass.
- The worst-case building: every prompt ≤ cap and evidence still present.
- Second chance:
  - A 3-building batch failing 'retry' twice is re-asked as a, b, c alone, each with its own lines.
  - A 'timeout' is not re-asked.
  - A single building is not asked a third time.
- A split batch's described half is not re-asked in the second chance.
- A line batch of 10 failing twice is re-asked as 5 and 5. On the next run, cached line batches and halves are not asked; only the line batch that never answered is (2 calls), and tokens equal those calls exactly. A one-line batch is not asked a third time.
- A line batch too big for one prompt is asked in halves, with every prompt ≤ cap.

Updated existing tests (no assertion weakened):
- Round 3 E "the retry is once", round 5 I1, round 6 M2, round 7 N1, round 6 M1: 4 calls became 6 (d1's two buildings each get a second chance). Token and warn assertions are unchanged.
- Fix wave I2 heavy building: it is now asked. The test asserts prompt ≤ cap, `(+9 more)` ×2, `(+6 more)` ×4, the building described, and the district named.
- "each batch lists at most EDGES_PER_BUILDING lines": a's batch still lists the same 4. `e-a--d` and `e-a--e` now go out in one line-only batch and are described.

Runs:
- `vitest run tests/electron/world tests/shared tests/renderer/world`: 86 files, 1839 passed, 1 skipped.
- Coverage on label.ts and labelPrompt.ts: 100% statements (535/535), branches (314/314), functions (114/114) and lines (413/413).
- `tsc` for node, web and test configs: 0 errors. `eslint --report-unused-disable-directives` on the three files: clean.
- World e2e (world-ask, world-engine, world-view, world-visual) with the tw3.sh build swap: 37 passed, 2 skipped (14.1 min). tw4.sh was run afterwards, and none of the three swap files is committed.

## CI
Tests workflow run 44455773821 on 7137e4d3: **completed, success**. All 17 jobs passed: unit on windows, macos and ubuntu (the windows job carries the coverage gate), e2e-full 1-4, e2e-windows 1-4, e2e-smoke-macos, static, relay, mobile, installer-update and package-verify.


---

# Fix round 1 (review: caveat-1-review.md)

Commit **b8377775** (`lumopolis: every line keeps an excerpt of its own, a part a reply left out is asked again, and a pass with no model stops asking`). Files: `src/main/world/label.ts`, `src/main/world/labelPrompt.ts` (a comment only), `tests/electron/worldLabel.test.ts`, `tests/electron/worldCompile.test.ts`. In worldCompile.test.ts only my hunks were staged, written to the index from HEAD plus my edits. The caveat-2 agent's uncommitted hunk in that file stays in the working tree.

## What changed, and the tests that cover it
All tests are in `tests/electron/worldLabel.test.ts`, under `describe('caveat 1 fix round 1')` unless noted.

- **I1, the line batch budget.**
  - **Change:** `collectLineExcerpts` takes excerpts in rounds: every line's first excerpt, then every line's second. Each is cut to `LINE_EXCERPT_CHARS`, now derived as `LINE_BATCH_EXCERPT_BUDGET / (LINES_PER_BATCH * MAX_EXCERPTS_PER_LINE)` = 700, so a full batch carries at most 14k excerpt chars. The first round is the batch's `core`. Trimming to fit drops second excerpts only. A batch that does not fit with its core is asked in halves, and a single line is listed short (SHORT_FIT).
  - **Comment:** the "stays well under" comment is replaced by the measured figure.
  - **Tests:**
    - `I1: a full line batch with realistic 1200-char excerpts keeps every line its own excerpts and stays well under the cap`: 10 boundary lines, two `via` each, real code with quotes. Both excerpts of every line are present (20 refs), and the prompt measures exactly **19,145** command chars against the 28,000 cap.
    - `I1: excerpts all of quotes still leave every line one excerpt of its own; the second ones drop first`
    - `I1: a line batch whose lines' first excerpts do not fit together is asked in halves, each line with its own`: `maxPromptChars` 9,000 gives 5 + 5 lines, each line keeps its own first excerpt, and each prompt is at most 9,000.
    - `I1: a file head shared by lines of one batch is read once; a read that throws or comes back blank is skipped`
- **I2, a reply that leaves parts out.**
  - **Rule:** a reply is cached when it described at least one part the batch asked about, a building or a line. For a batch that asks about no part, any accepted field counts. A reply that described none of its parts is not cached, and a cached value like that is treated as a miss. The second chance is worked out from the reply whether it came from the model or the cache. So the parts a cached partial reply left out are asked again each pass in their own smaller batches, which have their own prompts and cache entries, until they are described. A cached reply never hides a part.
  - **Shape of the second chance:** one batch per building that was left out, with its lines. Lines left out whose buildings were described go into line-only chunks. A line batch's lines left out are asked in halves.
  - **Tests:**
    - `I2: a reply that leaves parts out is cached; the parts it left out are asked again, smaller, and the next pass is all cache`: calls `a b c|3 lines`, then `c|e-c--a`, then `|e-a--b e-b--c`. All parts end up described, and the next pass makes 0 calls with identical labels.
    - `I2: a line batch reply that leaves lines out has them asked again in halves of the batch`: line batches of 10, 5 and 4.
    - `I2 and M1: a model that answers but never describes is asked a bounded number of times, and never the same prompt twice`
    - Updated to the rule: `caches only a reply with an accepted field...` (now only d1's reply is cached) and `tolerates a json fence and caches the raw reply`.
- **M1, no identical second prompt.** A second-chance batch whose cache key is already in the pass's `sent` set is not sent, and the log does not count it.
  - **Test:** `M1: a second chance that would repeat a prompt already sent is not sent, and the log does not count it`: calls `a, a b, a b, b, c, c`, and the log says "2 batches asked a second time".
- **M2, no model reachable.** A pass counts calls that came back with nothing within `LABEL_NO_MODEL_MS`. Once `NO_MODEL_STRIKES` (2) of them have arrived and none reached a model, the rest of the pass, second chance included, returns `failed: 'later'` without a call. The log ends with `; no model reachable, the rest was not asked`. Cached batches are still served.
  - **Test:** `M2: with no model reachable the pass stops after NO_MODEL_STRIKES quick refusals, second chance included`. It checks the call count is between 2 and LABEL_CONCURRENCY, the tokens are 0, there is no warning, and the cache is still served.
  - **Updated tests:** the round-5 I1 quick test, N1 and monotonic.
  - **worldCompile.test.ts:** two tests mocked "no model" for the other districts with a quick `null`. Under M2 that now stops the pass, so they return `'{}'` instead. `changed without a previous doc...` now expects 8 calls: 3 batches plus 5 second-chance batches for the parts a `'{}'` reply left out.
- **M5, the untouched end on an incremental re-label.** `LabelDeps.part?: (id) => {name, members} | undefined` is consulted when a line's end is not in the batch. It supplies the end's name, its listed files, and its files for the importer scan and excerpts. An end it does not know keeps its id.
  - **Test:** `M5: on an incremental re-label a line's untouched end is named, and its files listed and read, through deps.part`
- **M6, the size after SHORT_FIT.** The size is checked again after shortening. A part still over the cap is not sent, with the warning `[world label] too big to ask even listed short: <ids>`. The comments for labelPrompt.ts SHORT_FIT and for label.ts are corrected.
  - **Tests:**
    - `M6: a part still over the cap once listed short is not sent, and the warning names it`
    - `M6: a single line over the cap with its first excerpt is listed short and still asked, within the cap`
    - `M6: the true worst case fits once listed short...`: every name, path, key and file at its longest, made of lone surrogates (`\ud800`, 7 command chars each, against 4 for a quote), with slug ids cut at 200. Both the building's own prompt and a single-line batch fit under 28,000 and still carry `[E1]`.
- **M3 (optional):** not done as a separate change. Round 3 E is unchanged; the new I2 and M1 tests check the building list of every call.

## Commands and output
- `npx vitest run tests/electron/worldLabel.test.ts --coverage --coverage.include=src/main/world/label.ts --coverage.include=src/main/world/labelPrompt.ts` printed `Tests  108 passed (108)` and `Statements 100% (594/594), Branches 100% (346/346), Functions 100% (123/123), Lines 100% (459/459)`.
- `npx vitest run tests/electron/world tests/shared tests/renderer/world`:
  - First run: 3 failures in worldCompile.test.ts, described above, which I then fixed.
  - Re-run of `tests/electron/worldCompile.test.ts tests/electron/mainIpcMemory.test.ts`: worldCompile passed, with 1 mainIpcMemory failure ("a running world host is told them"). That test passes on its own (`1 passed`); it is the known false failure under concurrent runs and unrelated to this change.
- `npx tsc --noEmit -p tsconfig.node.json --composite false` gave 0, `-p tsconfig.web.json --composite false` gave 0, and `-p tsconfig.test.json` gave 0. `npx eslint src/main/world/label.ts src/main/world/labelPrompt.ts tests/electron/worldLabel.test.ts` gave 0.
- No electron-vite build, e2e, tw3.sh or tw4.sh was run, as instructed.

## Concerns
- **M5 wiring:** `compile.ts` (owned by the caveat-2 agent; I did not touch it) still calls `labelWorld(sub, deps)` without `part`. Until its owner adds `part: (id) => g.buildings.find((b) => b.id === id)` (the full grouping's building, which has `name` and `members`), an untouched end in a live incremental re-label is still named by its id. The label.ts side is done and tested.
- **Local test runs:** worldCompile.test.ts was verified against the working-tree compile.ts and group.ts, which include caveat 2's uncommitted changes. CI checks the committed state.

## CI (fix round 1)
Tests workflow run 44463278299 on b8377775: **completed, success**. All 17 jobs passed.
