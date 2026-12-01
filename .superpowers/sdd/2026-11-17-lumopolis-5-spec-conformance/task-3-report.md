# Task 3 report: token cost is visible (#14)

## Changes
- src/shared/world/tokens.ts (new): estimateTokens (ceil(len/4)); formatTokens (<999.5 whole, k with one decimal, M from 999,950, negative/non-finite = "no tokens"). Rounding uses Math.round(n/100)/10 so 3150 gives 3.2k (toFixed gave 3.1k).
- types.ts: AskResult ok arm, DesignDraftResult, DesignRefineResult gain tokens; WorldDoc.labelTokens optional.
- validate.ts: labelTokens absent loads; non-number is dropped (doc returned without it).
- askRunner.ts: tokens = estimate(prompt)+estimate(output); error arms carry none.
- designer.ts: run() returns tokens (task + output); draft and refine pass it through.
- label.ts: Labels.tokens; every llm call adds estimate(prompt)+estimate(reply or ''); cache hits add 0.
- compile.ts: doc.labelTokens = labels.tokens; incremental labelAll sets labels.tokens = fresh.tokens (only its own calls).
- useWorldAsk.ts: cost {answer, session}; session ref resets on root change; failed/cancelled asks add nothing; design refine counts too.
- WorldAsk.tsx: world-ask-cost line under the input row while an answer is shown.
- WorldToolbar.tsx / WorldView.tsx: world-label-cost; WorldView reads worldSettingsGet (re-read when the doc changes) and hides the line while labelling is off or the doc has no labelTokens.
- LumopolisSettings.tsx: the cost note paragraph (exact copy).

## Placement
world-label-cost is a basis-full 11px muted row at the end of the toolbar's flex-wrap (a thin line under the controls), rendered only when there is something to say. It never shifts the controls. The Ask-bar line is 11px muted, centred, wraps.

## Tests
- 64 files / 1251 tests pass for tests/shared, tests/electron/world*, tests/renderer/world, LumopolisSettings; COV over all 11 changed src files: 100/100/100/100 (incl. LumopolisSettings.tsx).
- TSC clean, eslint 0 problems on changed files, all changed files decode as UTF-8.
- E2E (world-ask + world-view): 12 passed, 1 skipped (pre-existing labelling-on chip test). out/ built with the Tailwind 3 postcss/index.css/tailwind.config.js temporarily restored from ffb150ae^, reverted before commit.
- Two existing label tests were updated: warm-cache runs now report tokens 0.

## Concerns
- "about 42k tokens" in the brief renders as "about 42.0k tokens" under the one-decimal rule.
- Failed settings read leaves labelling treated as on (line shown).
