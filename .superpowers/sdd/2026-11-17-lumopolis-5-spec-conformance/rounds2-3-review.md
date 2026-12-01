# Review: Round 2 and Round 3 commits (6e668de4..c0b23bcd)

Verdict: needs fixes (one Important, no Critical; the rest are Minor).
Counts: Critical 0, Important 1, Minor 8.

Method: read the diff and the surrounding source (watchGuard run gate, label.ts, worldHost, threeRenderer tier code,
answerProtocol/answerMarkdown, cardFacts). Test suites were not re-run.

## Per-commit judgement

| Commit | Fixes what it claims | Notes |
|---|---|---|
| 6e668de4 N1 | Yes | `loop().catch(log).finally(delete)` frees the key on any throw. Test is real. |
| dd55bfa7, e0d23b25, 2cf428a7 N2/N3 | Yes, with a small recall regression | See M1, M2. Timing test is a real wall-clock bound (best of three), not vacuous. |
| c65100bc N4 | Yes | Round counter in the doc is the right place. See M3 for the one way a false Re-layout can still fire. |
| 77463e33, 97db3f44 A | Yes | `ownTier` is applied at all three places that hide far-tier buildings (group visibility, batch regroup, far pick list). See M5. |
| 7caed5c6 B | Yes | Regex is linear, mixed/reversed/over-long groups left alone. See M4. |
| 8d4efcd6 C | Yes | See M7. |
| d8d88b12 D | Yes | Gate pacing is correct; see M6 for the cadence side effect. |
| 13f58c46 E1 | Mechanism works, but see I1 | Retry is bounded to once and halves retry only the failed half (verified via the cache key). |
| c0b23bcd E2 | Yes | See M8. |

## Important

### I1. The E1 retry doubles cost and wall time for failures that a second try cannot fix, and counts phantom tokens
- File: src/main/world/label.ts:563-568 (`labelWithRetry`), :589; source of the failure signal :522-531 (`labelBatch`), timeout in src/main/world/worldHost.ts:448-451 (`askMain`).
- Scenario 1, timeout: a batch's call hits LLM_TIMEOUT_MS (150 s). `askMain` only deletes the waiter and resolves null; the headless process in main keeps running. The retry starts a second headless call for the same prompt immediately. With LABEL_CONCURRENCY 4 that is up to 8 live model processes, and one batch can hold a project's labelling run for 300 s instead of 150 s. A slow or overloaded model is the case where a second concurrent call is least useful.
- Scenario 2, instant null: `makeWorldLlm` (index.ts:2727) returns null at once when the agent is missing, consent is off or a quota is hit. Every batch is now called twice back to back. No model ever ran, but `out.tokens += estimateTokens(prompt)` is added for both calls, so `labelTokens` (shown to the person as spend) doubles. The test "the retry is once ... both calls count" pins exactly this (4 calls, tokens = sum of prompts), so the doubling is intended, but the number is a fiction when the call never reached a model.
- Scenario 3, a reply that is prose, not JSON, every time (a model that ignores the format): every pass pays 2x, and nothing is cached, so it repeats every compile.
- The report itself says the cause of the 54/60 gap is inferred, not proven by a log. The retry is a guess at the cause with a cost on every failing batch.
- Fix: (a) retry only when the first call returned a reply or failed quickly, not on a timeout (return a distinct `timedOut` marker from `askMain`, or measure elapsed time in `labelBatch` and skip the retry above, say, 30 s), or abort/ignore the first call before retrying; (b) count tokens only when a call actually ran (have `llm` distinguish "no model" from "no reply", or skip tokens when the call returned in under a few ms and null); (c) add one cheap log line per retry (`[world label] batch retried: <district>`), which would also prove or disprove the E1 theory next time.

## Minor

### M1. Bounded type-only scan loses real type-only imports with long lists
- src/main/world/techStack.ts:112, :114. `\{[^{}]{0,2000}\}` stops matching a braced list longer than 2,000 characters (roughly 100+ names, for example a generated file importing every model type from a package). That `import type { ... } from 'x'` is no longer dropped, so a type-only package (`three`, `electron`, `@azure/...`) shows as a technology chip, the exact N2 bug the commit fixes for aliases. The BRACED cap has the mirror effect for `import { type A, type B ... }`.
- Fix: raise the cap to something like 20,000 (the `[^{}]` class makes it linear per start anyway; the cost problem was the unclosed-brace scan, which the `{` exclusion already bounds). Add a 3,000-character type import to the test.

### M2. `export type * from 'x'` and `import type A, ...` are no longer recognised
- src/main/world/techStack.ts:112. The old `[^'"`;]*?` matched `export type * from 'pkg'` (TS 5.0 syntax, common in barrel files). The new alternatives need `* as name`, so a bare `*` falls through and the package is kept as a technology.
- Fix: change `\*\s+as\s+[\w$]+` to `\*(?:\s+as\s+[\w$]+)?` and add a test line.

### M3. A Re-layout can still be signalled falsely when the round is dropped
- src/renderer/src/world/engine/createWorldViewer.ts (`relaidSince`), src/main/world/layout.ts:165, src/shared/world/designPatch.ts (rebuilds layout without `round`, noted in the report).
- Scenario: stored world at round 2; any compile whose `previous` is null (invalid or version-mismatched stored doc) or any path that rebuilds `layout` without carrying `round` yields round undefined, so `(next ?? 0) !== (prev ?? 0)` is 0 vs 2 and the viewer closes the open building and flies the camera as if the person pressed Re-layout. Rare, but the failure mode is the same camera jump N4 set out to remove, and the report already lists the design-world case as open.
- Fix: carry `round` in designPatch (and anywhere `layout` is rebuilt); treat `next.round === undefined` as "unknown, keep the view" rather than 0.

### M4. splitGroups runs on the whole raw reply, including the world-actions JSON
- src/shared/world/answerProtocol.ts:212. The replacement is applied before the fenced block is cut out. A tour caption such as `"caption":"see [E3-E5]"` is rewritten to `[E3] [E4] [E5]` inside the JSON. It stays valid JSON, so nothing breaks, but captions get chip markers. Harmless today; cheaper to be exact.
- Fix: apply `splitGroups` to `marked` (the prose) after the blocks are removed, or skip text inside the fence.
- Related edge (documented, acceptable): `[E1-E2-E3]` and `[E1, E2-E4]` are handled; `[E1 and E2]` and `[E1; E2]` are not split. Tell the model "one marker per bracket" in ANSWER_PROTOCOL; the prompt currently only says "Cite evidence inline as [E<n>]".

### M5. Planned parts drawn from far away have no name label, and the e2e check cannot see that
- src/renderer/src/world/engine/threeRenderer.ts:1927 (`buildingNamesShown(tier)` is false at the districts tier). A wireframe now drawn from far away on no district has no building name, while orbs and hover names do show. In a linked build world the whole-project view opens on unlabelled wireframes.
- The new `isShown` (threeRenderer.ts:2376) is true for any in-district building, so `shownWireframes` is "drawn itself or under a slab", not "visible with a name". It does catch the bug fixed (an unowned part with a hidden group returns false), so the test is not vacuous, but it cannot distinguish a drawn part from a labelled one.
- Fix: let `buildingNamesShown` follow `ownTier` per node (use `ownTier(n.id, tier, districtOf) !== 'districts'` for the budget candidates), or accept and say so.

### M6. Live recompiles now run at most every 2 s, which feeds the labelling queue faster
- src/main/world/worldHost.ts:395 (`WATCH_RECOMPILE_MS` 100), src/main/codeWatch.ts:115-121. Before: window 2 s plus host debounce 1.5 s, so about 3.5 s between recompiles. Now about 2 s. Every recompile whose changed building misses the label cache calls `labelLater`, which asks the model for that building. During active editing the per-file labelling cost rises proportionally. It is bounded (one labelling run per project, coalesced), so not a defect, but it is a cost increase the report does not mention.
- Fix (optional): none required; mention it, or keep the host debounce at 500 ms.

### M7. spokenText does not pause after headings or unterminated paragraph lines
- src/shared/world/answerMarkdown.ts:98-102. List items go through `paused`, paragraph lines do not. A heading rendered as a bold line without punctuation ("Overview") is read straight into the next sentence. The protocol forbids headings, so only a non-compliant model triggers it. Also `paused('')` returns `'.'`, producing "2. ." for an empty item.
- Fix: apply `paused` to heading/bold-only lines and skip empty items.

### M8. The card wording asserts things nobody checked
- src/shared/world/cardFacts.ts:38-52. "Nothing in the code records why yet." is shown for every undescribed line, including lines simply beyond the 4-lines-per-building labelling cap or not yet reached by a pending labelling run. That states a fact about the code that was never examined, against the honesty rule the spec applies to labels. Also `edgeFromCode` ignores `twoWay` and would print "From the code:" for a planned (design) line with empty `how`, where there is no code at all (designPatch always sets one `how` claim today, so this is latent).
- Fix: "Not described yet; the code alone does not say why." and gate `edgeFromCode` on the edge being a built edge (`doc.edges`), not a proposal edge.

## Tests: pinned versus vacuous

- Pinning: gate `minGapMs` test (checks both the short first window and the 2 s gap, plus leading mode), the two codeWatch default tests, the label retry tests (call counts per district, token sum, `{}` not retried, split-batch cache reuse `['a b','c','c']`), the N4 viewer test (shift without round keeps the view, repeated round keeps, new round flies), the host round tests (1, then carried, then 2), pickFocus (unowned part group and mesh visible and pickable at districts tier, empty-districts case), splitGroups (mixed, reversed, over-long, chained dashes, non-citations), spokenText through WorldAsk.
- Wall-clock tests: N3 linear-time (best of three, 200 ms; a quadratic regression takes seconds, so it still fails correctly) and the worldHost 100 ms test (`Date.now() - sent < 1000` with a 1000 ms waitFor; it fails against the old 1500 ms debounce, so it is real, but it is loose).
- Weak spots: `setup3d`'s `isShown` mock (`id !== 'b1'`) only proves the viewer passes the renderer's answer through; the real logic is covered in pickFocus. The two worldCompile tests were changed from `null` to `{}` replies to keep passing under the retry; that is correct (null now means "failed, retry") but worth knowing. No test covers the E1 retry on a timeout against the real `askMain` (I1), nor a type-only import over 2,000 characters (M1).

## Problems in untouched code (brief)

- worldClient `notifyChanged` (src/main/world/worldClient.ts:444-458): two notifications handled concurrently can reach the host out of order if the first's git status is slow (now up to 900 ms against a 2 s gap, so unlikely). Pre-existing, not worsened.
- labelBatch's cache write `deps.cache.set(key, raw)` stores the raw reply before checking all fields; unchanged by these commits.
