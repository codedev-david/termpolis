# Task 5 report: cards to the spec (commit 3b913c73, pushed to main)

## Changes
- shared: types.ts (claims, nameState, EvidenceKind 'person'), validate.ts (defaults claims [] and nameState 'observed'), designPatch.ts.
- main/world: annotations.ts (new store, caps 400/8/20), compile.ts (Seen in code claims, up to 3, annotation merge incl. design worlds), testStatus.ts (testClaims), group.ts, worldHost.ts (annotate; bumps generatedAt so the pane reloads), worldClient.ts (annotate, 'No part with that id.'), ipc.ts (world:annotate, person evidence 'confirmed in Lumopolis').
- preload/index.ts and renderer types: worldAnnotate.
- renderer: cards.ts (claim states, evidence buttons, '(name suggested by AI)', gap text), createWorldViewer.ts (tech: cards, highlight), WorldCard.tsx (onTech/onConfirm/onEvidence), WorldView.tsx (openTech, confirm, evidence), EvidenceView.tsx (new, shared with WorldAnswer).
- e2e: Drawn.highlighted; new test 7 (chip opens glossary and highlights 2+), console check is test 8.

## Evidence
- Unit: world suites green; src/main/world/** and renderer world files 100%; preload within the repo gate.
- tsc clean. e2e world-view + world-ask: 13 passed, 1 skipped (as before).
- Test 5 (typing p95) is load-sensitive: one run showed 64 ms, a rerun 32 ms.

## Decisions and concerns
- Evidence buttons carry data-evidence as escaped JSON {kind, ref} (brief said <i>). All claim text and refs are escaped; an img onerror test confirms it renders as text.
- annotate bumps generatedAt (the pane skips same-generatedAt docs). On design worlds the host save could race main's designer save; the store re-merge is idempotent so it self-heals on the next compile.
- The e2e project has no model labels, so buildings have no chips; test 7 follows card links until a card with a chip appears (edges to spawned agents/services carry Spawn / HTTP client).
- The temporary Tailwind v3 restore used to build out/ was reverted; not in the commit.

## Fix round 1
- I1: annotations.ts gains `withAnnotations(store, annotations)`: design keys (`design:<id>`) are merged with the stored annotations on load and on save (idempotent: `mergeAnnotations` replaces person claims). The designer's store in main/index.ts and the host's store are both wrapped, so draft, refine, open and get all carry confirms whatever order the writes landed in. A write racing between the list and the save can still lose the file copy, but the next read re-merges it. The earlier "self-heals on next compile" claim was wrong for design worlds and is superseded.
- M1: WorldCard `readEvidence` wraps JSON.parse in try/catch and checks kind is a known kind and ref a string; a bad value is ignored.
- Tests: worldDesigner (confirm during refine is in the saved design; read after out-of-band save shows it once; other keys pass through), WorldParts (bad evidence ignored).
- Commands and results:
  - merged main run (`grep -rl "main/index\|world/ipc" tests` + tests/electron/world*.test.ts, 78 files, coverage on src/main/world/**): 68 passed, 1 skipped; Statements 100% (3680/3680), Branches 100% (1983/1983), Functions 100%, Lines 100%.
  - `vitest run tests/renderer/world --coverage` (components/World + world/): 460 passed; 100% on all four.
  - `npx tsc --noEmit -p .`: no output (clean). `npx eslint` on touched dirs/files: 0 errors, 154 warnings (existing).
  - No e2e rerun (only WorldCard parse changed in the renderer).
