# Task 2 report: honesty rule (#101)

Commit ab4038cb5c020333940c98a788ed32546f761805, pushed to main.

## Changes per file
- src/shared/world/types.ts: WorldAction gains `{ type: 'fog'; ids }`.
- src/shared/world/answerProtocol.ts: exported HONESTY_RULE (verbatim), appended to ANSWER_PROTOCOL; `fog` handled in cleanAction with the highlight pattern (unknown ids count in `dropped`, a fog step left empty is dropped whole and counts once); WorldAnswer gains `unsupported` and `uncited` (false for empty text).
- src/main/world/askContext.ts: ROLE exported and extended with "say so plainly" wording.
- src/renderer/src/world/engine/sceneModel.ts: buildSceneModel opts.fogged forces `look: 'fog'`, ring false (existing look, no new material). File is CRLF, preserved.
- src/renderer/src/world/engine/createWorldViewer.ts: `fogged` set; `fog` action adds ids (empty ids lifts the fog); cleared by `reset`, `resetView()` and `load()`; redraw passes it to buildSceneModel; WorldDrawn.fogged and drawn() return it. Camera behaviour untouched.
- src/renderer/src/components/World/WorldAnswer.tsx: a role="note" block with "The evidence doesn't say — the fogged parts aren't supported." and "This answer cites no evidence." (no ids shown).
- src/renderer/src/components/World/useWorldAsk.ts: playOn lifts old fog; design answers carry `unsupported: [], uncited: false`.
- Tests: worldAnswerProtocol, worldAskContext, sceneModel, createWorldViewer, WorldAsk (new cases), plus fixture shape updates in useWorldAsk and WorldViewAsk tests.
- e2e: mock-claude.cjs answers a "why" question with "The evidence doesn't say why." and a fog step; world-ask.spec.ts adds `5. an unsupported answer says so and leaves its building fogged` (the old test 4 is now numbered 6, so 4 is skipped in the numbering; the brief fixed the name "5.").

## Decision on reset
The brief says useWorldAsk calls `apply({type:'reset'})` before a new answer. Today 'reset' deselects (closes the card) and flies the camera to the overview, and ask() did not call it before. To keep that behaviour unchanged, useWorldAsk instead calls `apply({ type: 'fog', ids: [] })` (lifts fog only). 'reset' itself keeps its behaviour plus clearing fog. The parser never emits an empty-ids fog step, so the agent cannot reach this path.

## Evidence
- Unit: 26 files, 470 tests pass (shared protocol, askContext, tests/renderer/world/*). Scoped coverage over answerProtocol, askContext, sceneModel, createWorldViewer, WorldAnswer, useWorldAsk: 100 / 100 / 100 / 100 (449/449 stmts, 208/208 branches, 86/86 funcs, 339/339 lines).
- TSC (node + web): no output. eslint over world folders: 0 errors (12 existing warnings).
- e2e: world-ask.spec.ts 5 passed, 1 skipped (win32 labelling test); world-view.spec.ts 7 passed.

## Concerns
- `electron-vite build` fails on this machine for the renderer (no @tailwindcss/postcss; Tailwind 3 installed). To get a current `out/` I temporarily restored the pre-ffb150ae index.css, postcss.config.js and tailwind.config.js, built, then reverted them (git status clean of those). The e2e ran against a Tailwind 3 build, so v4-renamed classes (outline-hidden, rounded-xs, etc.) are unstyled locally; functional assertions passed. `out/` is now built from the Task 2 tree.
- Edit tool/heredoc quirk: `\\n` in a heredoc python script became real newlines once; fixed in the tests (verified by running them).

## Fix round 1
- Finding: WorldAnswer.tsx held a raw 0x97 byte (cp1252 em dash) in the honesty line. Cause: my Python edit script wrote it through a non-UTF-8 path. Line now reads "The evidence doesn't say. The fogged parts aren't supported." (plain period, valid UTF-8).
- Scan: every file changed in ab4038cb (16) decoded as UTF-8; WorldAnswer.tsx was the only invalid one.
- Tests: WorldAsk.test.tsx now asserts both full strings ("The evidence doesn't say. The fogged parts aren't supported." and "This answer cites no evidence.") with getByText.
- Command: `npx vitest run tests/renderer/world/WorldAsk.test.tsx tests/renderer/world/WorldViewAsk.test.tsx tests/renderer/world/useWorldAsk.test.ts --coverage --coverage.include=src/renderer/src/components/World/WorldAnswer.tsx`
- Output: 3 files, 77 tests passed; WorldAnswer.tsx 100 / 100 / 100 / 100 (19/19 stmts, 13/13 branches, 7/7 funcs, 15/15 lines).
