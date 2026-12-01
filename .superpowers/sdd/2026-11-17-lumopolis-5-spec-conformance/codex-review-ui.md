# Independent review: World pane UI and Ask state (Codex on david-linux, 2026-11-23, main at 9dc50530)

Status: unverified. Check each finding against the code before fixing it. There are no Critical findings.

## Important

**U1. The mic can start recording after the pane closes.**
- Trigger: hold the mic, close the pane while the permission prompt is pending, then grant access.
- Unmount does not invalidate the pending `getUserMedia`. The audio graph and meter start, and the OS mic indicator stays on.
- Fix: track a capture generation. A stream that arrives for a stale capture is stopped at once.
- Where: `src/renderer/src/hooks/useVoiceInput.ts:234`, `:325`.

**U2. A voice question can land in the wrong project.**
- Trigger: record in A, release, then switch to B while transcription is pending.
- The result submits against B, or replaces B's draft or running Ask.
- Fix: scope capture and transcription to the world they started in. Discard the result if the world changed or the pane closed.
- Where: `useVoiceInput.ts:131`, `src/renderer/src/components/World/WorldAsk.tsx:61`, `App.tsx:1264`.

**U3. A cancelled Ask can still start in main.**
- Trigger: press Escape while the model-settings lookup is pending.
- The continuation still sends the Ask. If a newer Ask is already running, main's per-root cancel kills the newer one, and its Thinking indicator vanishes with no answer.
- A cancelled design refinement can still reach the save path.
- Fix: recheck the request id after the settings lookup and before each IPC call. Design refinements need request-scoped cancel through save.
- Where: `useWorldAsk.ts:148`, `src/main/world/askRunner.ts:110`, `designer.ts:258`.

**U4. A late card edit can replace the new project's map.**
- Trigger: confirm a claim in A, then switch to B before the annotation write returns.
- A's document is drawn under B's title.
- Fix: capture the world identity and activation when the write starts, and verify both before applying the response.
- Where: `WorldView.tsx:617`, `:725`, `useWorldAsk.ts:171`.

**U5. Closing an answer or asking again leaves part of the old tour running.**
- Dismissal clears only the reveal timers. The viewer's cancel stops the queue and pulses, but not the active flight.
- Fix: both paths cancel the active flight and the remaining steps.
- Where: `useWorldAsk.ts:128`, `:209`, `src/renderer/src/world/engine/createWorldViewer.ts:660`.

**U6. Switching to 2D mid-tour holds back map refreshes.**
- The hidden viewer's animation frame is cancelled, but the Ask hook still waits for the flight. The newer document stays on hold, so the flat map is stale.
- Fix: on switching to 2D, settle the camera actions, reveal the remaining text, and release the held update.
- Where: `WorldView.tsx:393`, `:500`, `useWorldAsk.ts:114`, `threeRenderer.ts:2644`.

**U7. Enter submits during an IME composition.**
- The handler checks only `e.key`. Shift+Enter also submits.
- Fix: guard `isComposing`, with a `keyCode === 229` fallback, and give Shift+Enter an explicit behaviour.
- Where: `WorldAsk.tsx:208`.

## Minor

**U8. A failed recompile after a repository update is silent.**
- Progress is cleared on failure, and the old map stays up with no error.
- Where: `WorldView.tsx:367`.

**U9. The question length limits don't match.**
- The field clears before IPC rejects a question over 4,000 characters, and Retry resends the invalid question.
- Questions of 2,001–4,000 characters pass IPC but lose their tail in the prompt.
- Control characters pass validation.
- Fix: share one limit and keep a rejected draft.
- Where: `WorldAsk.tsx:149`, `src/main/world/ipc.ts:116`, `askContext.ts:151`.

**U10. Screen readers hear "Thinking" but not the answer.** The answer region has no live announcement. Fix: add a polite live region that announces each newly revealed sentence once.
- Where: `WorldAsk.tsx:161`, `WorldAnswer.tsx:152`.

**U11. Cancel has no button or hint while Thinking, and closing the answer drops focus.** Focus goes to the pane, not to the Ask field.
- Where: `WorldAsk.tsx:130`, `:161`, `WorldAnswer.tsx:190`, `WorldView.tsx:682`.

**U12. The Ask placeholder fails contrast.** `#6b7280` on `#252526` is about 3.17:1. The field also has no accessible name.
- Where: `WorldAsk.tsx:207`.

## Verified OK by Codex

- Blank questions are ignored.
- Ask and the evidence chips are native buttons.
- Reduced motion is honoured when the viewer is created.
- Visible error paths exist for the first compile, Ask failure or timeout, memory lock and timeout, mic denied, and no mic.
- No `.at`, `findLast` or `replaceAll`.

## Routing (controller)

The UI agent (branch t12/ui) takes U1–U12. These are the renderer-side parts. Its files are `useVoiceInput.ts`, `WorldAsk.tsx`, `useWorldAsk.ts`, `WorldView.tsx`, `WorldAnswer.tsx` and `App.tsx` (minimal changes).

The viewer side of U5 and U6 goes to WP2, which owns `createWorldViewer.ts` and `threeRenderer.ts`:
- `cancel()` stops the active camera flight and settles its promise;
- hiding the 3D viewer settles any flight that is pending.

The main side of U3, request-scoped cancel in `askRunner.ts` and `designer.ts`, goes to the UI agent only if the renderer-side recheck does not close the bug. Otherwise it is noted for WP4a.

Ruling: overlap with WP4a (small WorldView edits) and WPA2 (the `WorldAnswer` M8 note) is accepted and resolved at rebase. Why: these are different hunks, and holding U1–U12 back for them would cost a day. Cost if wrong: rebase conflicts, about an hour.
