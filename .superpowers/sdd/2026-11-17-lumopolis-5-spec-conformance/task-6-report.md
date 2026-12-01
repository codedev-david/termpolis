# Task 6 report: labelling honesty and richer context

## Changes
- src/main/world/labelContext.ts (new): createLabelContext(deps) gathers commits (git log -n 5, top 3 members), .md doc lines (async BFS, 200 files, 64 KB each, whole-word case-sensitive base names, 30 s per-root cache) and top 3 memory decisions; 8 s overall timeout; every failure gives no evidence.
- label.ts: every field cited ({value, evidence}); uncited/unknown-id citations keep the code-derived value; glossary lines without a citation dropped; BuildingLabel.nameInferred (true only when the cited name differs from the code name); context hook feeds collectExcerpts inside budget.
- labelPrompt.ts: LABEL_PROMPT_VERSION world-label-v2 (old uncited cache entries not reused); schema asks for evidence; non-file evidence kinds rendered.
- compile.ts: building nameState from nameInferred; incremental compile keeps inferred.
- worldHost.ts / worldClient.ts: context / context-result relay (mirrors llm), cleanEvidence sanitiser, 10 s host wait, labelling-off answers [].
- index.ts: worldLabelContext wired with safeGitAsync (5 s) and correctedSearch(kind decision, limit 3), passed as context.

## Evidence
- Merged run of 74 files (index/ipc matches + world suites): 2971 passed, src/main/world/** 100% across statements, branches, functions, lines.
- tsc node + web clean; eslint 0 errors (warnings pre-existing).
- e2e world-ask.spec.ts: 5 passed, 1 skipped (labelling-on chip test, skipped by the spec). out/ built with the Tailwind 3 config temporarily restored, then reverted.

## Decisions
- Memory query name derived from members (shared folder, else first file name), since the hook signature carries only members.
- Context logic lives in labelContext.ts so it is unit-covered; index.ts only wires git and memory.
- fsReadHead does not swallow close errors (callers already guard).

## Concerns
- index.ts wiring itself is not unit-covered beyond typecheck.
- Cited values are not persisted beyond nameInferred; edge label and tech stay uncited.
