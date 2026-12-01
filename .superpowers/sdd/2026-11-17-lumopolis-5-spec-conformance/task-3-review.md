# Task 3 review: token cost is visible (#14)

## Spec compliance: PASS
- estimateTokens = Math.ceil(len/4). formatTokens: 0 gives 'no tokens', 840, 3150 gives 3.2k (Math.round, not toFixed), 1.25M gives 1.3M; 999,950 gives 1.0M; negative or non-finite gives 'no tokens'. All tested.
- tokens on AskResult ok arm, DesignDraftResult, DesignRefineResult. Error arms carry none; a failed ask adds nothing (tested).
- Labels.tokens counts only calls that reached llm (cache hit returns before the call, so 0; tested). Incremental labelAll takes fresh.tokens only. compile copies it to doc.labelTokens.
- WorldDoc.labelTokens optional; validate keeps absent, keeps numbers, drops junk. Tested.
- testids world-ask-cost and world-label-cost; copy matches the brief. Settings copy is verbatim, with a test.
- sessionTokens resets on root change; design refine counts and shows the same line (tested in useWorldAsk and WorldAsk).
- Every figure says "about" (or "no tokens"/"cached, no tokens"). Report: 100% coverage on all 11 changed src files, TSC and eslint clean, e2e passed.
- Narrow pane: the toolbar line is a basis-full 11px row under the controls, so it cannot push controls; the Ask line is 11px, centred and wraps. No visual check by me, only the report's e2e.

## Quality: APPROVED
Small, matches existing patterns, tests assert real values (not just > 0).

Findings:
- Minor: a thrown llm call counts the prompt, an assumption stated in a comment and tested. Acceptable.
- Minor: when the settings read fails, labelling is treated as on, so the line shows. A defensible default, tested.
- Nit: the brief's "about 42k tokens" renders as "about 42.0k tokens" under the controller's one-decimal rule; consistent with the rule.
- Nit: formatTokens(0.3) would say "about 0 tokens". Counts are integers (ceil), so unreachable.
