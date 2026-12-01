# WP-VOICE re-review, fix round 1 (b9171c21..9ffe9158, t18/voice)

Read-only. Targeted vitest at 9ffe9158: useVoiceInput, WorldHome, TerminalPane = 386/386 passed. `tsc --noEmit` clean. No edits, commits or stash.

## Findings

- **I1: fixed.**
  - `notice` is written once: `useVoiceInput.ts:380` (cap timer). Cleared at `:280` (`start()`, before the mic-support check) and `:426` (`cancel()`). `errorMsg` is untouched by the cap.
  - Terminal: `TerminalPane.tsx:2380-2381` renders `voice-notice`, `role="status"`, grey 10px, gated on `voiceEnabled && voice.notice` only, so it shows in idle whatever the status.
  - DesignStart: `DesignStart.tsx:91`, `<p role="status">` in grey, no status gate.
  - Test: TerminalPane "hits the 5-minute cap..." asserts the text, `role=status`, and clearing on the next start. It fails on the old code (no notice, idle).
- **M1: fixed.** Stop's early (mic still starting) path and the no-chunks and no-speech paths now focus only when `!sinkRef.current` (`:226`, `:236`, `:252`, `:270`). Test "in sink mode, a stop never moves focus" asserts `focusActiveTerminal` not called; it fails on the old unconditional focus. Terminal behaviour is unchanged (focus kept).
- **M2: fixed.** Cap-timer leak tests run for cancel, track.onended and unmount (`vi.getTimerCount()` 0, after 2 while listening). The resume() cancel test now asserts `AudioContext.close` was called once. Both would fail if the timer left `cleanupCapture` or the superseded path skipped close.
- **M5: fixed** for the hook, TerminalPane and DesignStart (quiet `role=status`). WorldHome test asserts no `alert` and a `status`. The WorldAsk line is out of scope by ruling (`WorldAsk.tsx:246` still renders `errorMsg` only, which no longer carries the cap note).
- **M6: fixed.** `cancel()` clears `notice` (`:426`); a real error is kept (`s === 'error' ? s : 'idle'`). Test "cancel() after the cap, while its transcription runs" covers it.

## Other states
Error, idle, recording and transcribing are unchanged: `errorMsg` assignments (`:189`, `:215`, `:250`, `:282`) and statuses are untouched; `notice` is a separate state. `notice` joins the hook's return (`:451`) and its type (`:29`).

## ES2020
No `.at(`, `findLast` or `replaceAll` in the added source lines.

## New Critical or Important issues
None.

## Out of scope (not in verdict)
- `useVoiceInput.ts:202`, `if (!plan.text) {... focusActiveTerminal() }` in transcribe was not touched this round; in sink mode it may still move focus. Not verified further.
- No mutation run (no stash allowed); "fails without the fix" is by reading the assertions against the old code.

## Verdict
Approved. I1, M1, M2, M5, M6 fixed; 0 Critical, 0 Important new.
