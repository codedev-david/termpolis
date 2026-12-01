# Task 2 review (honesty rule, #101), ab4038cb

## Spec Compliance
- Spec compliant (one copy defect noted below under Important; the required strings are present).
- HONESTY_RULE text matches the brief verbatim (answerProtocol.ts) and is appended to ANSWER_PROTOCOL; the fog step example `{"type":"fog","ids":[...]}` is inside it.
- WorldAnswer is `{ text, actions, evidence, dropped, unsupported, uncited }`; `unsupported` comes from fog steps, `uncited` is false for empty text (also in the catch path).
- buildSceneModel `fogged` option forces look 'fog' (ring false); WorldDrawn.fogged and drawn() return it. The set is cleared by reset, resetView and load.
- e2e test 5 exists with the exact name, checks "evidence doesn't say" and drawn().fogged, and mock-claude fogs the first building id on "why". Numbering gap (4 skipped, old 4 became 6) is harmless.
- Copy contains "The evidence doesn't say" and "This answer cites no evidence"; ids are not shown (test asserts not.toContain('b1')).
- Coverage 100% is claimed in the report; every new branch has a test in the diff (fog add/clear, reset had-fog, resetView, load, uncited, empty fog). Not re-run.

## Reset deviation: accepted
`apply({type:'reset'})` in useWorldAsk would deselect (close the card) and fly the camera to overview before every answer, a user-visible regression the brief did not intend. The brief's goal, that old fog does not carry into the next answer, is met by `apply({type:'fog', ids:[]})`, and a test asserts both the call and that reset is not called. The spec says only that related items stay fogged. Cost: an empty-ids fog action overloads the type (comment says the parser never yields it). Acceptable; see Minor 2.

## Strengths
Tight, well-tested change. Reuses the existing 'fog' look. Parser keeps the highlight id-validation pattern. Honest e2e covering the lift on the next answer.

## Issues
### Critical
None.
### Important
1. src/renderer/src/components/World/WorldAnswer.tsx:57 (new line): the dash between "say" and "the fogged parts" is a raw 0x97 byte (cp1252 em dash), not valid UTF-8. The renderer will show U+FFFD (a replacement box) in the user-facing honesty line. Tests pass because they only assert the "The evidence doesn't say" prefix. Fix: replace the byte with a UTF-8 character or, better, a plain period/comma (the repo style avoids em dashes), e.g. "The evidence doesn't say. The fogged parts aren't supported." Add a test assertion on the full string, or check the file bytes are valid UTF-8.
### Minor
1. The fog step accepts any known id (district, edge, external), but sceneModel fogs buildings only; the note "the fogged parts aren't supported" is then misleading for non-building ids. Consider filtering to building ids in the parser or noting it.
2. `fog` with empty ids as "lift" is an implicit protocol; a distinct internal method (e.g. viewer.clearFog()) would be clearer, but costs interface surface. Optional.
3. Local e2e ran against a Tailwind 3 build (report concern); functional assertions only. Re-verify styling of the new note in CI.

## Assessment
**Task quality:** Needs fixes
**Reasoning:** Logic, tests and the reset deviation are sound, but the corrupted dash ships a visible replacement character in user copy; a one-line fix.
