# WP-VOICE: voice input cancellation, mic lifetime and Groq deadline (T8, T9, T10)

**Worktree:** `C:\Users\DavidEngelhart\repos\termpolis-voice`
**Branch:** `t18/voice`, base origin/main `85d95ec2`.

node_modules is a junction. Never delete it, never `git clean -x`, and never npm install.

Read `parallel-common.md` in this folder first. Its rules bind you:
- the shared e2e lock;
- the EDR rules;
- the vitest env;
- the commit rules;
- no subagents.

Then read rows T8, T9 and T10, plus the "Proposed WPs" and "User-facing strings" sections, in `codex-review-tours-voice-verified.md` in this folder. They are verified findings with file:line evidence.

## Files you own

- `src/renderer/src/hooks/useVoiceInput.ts`
- `src/renderer/src/lib/voice/voiceEngines.ts`
- `src/main/groqTranscription.ts`
- the `voice:transcribe` handler in `src/main/index.ts`, only if the deadline must be threaded there
- their tests: `tests/renderer/useVoiceInput.test.ts`, `tests/renderer/voiceEngines.test.ts`, `tests/electron/groqTranscription.test.ts`

Do NOT edit `WorldAsk.tsx`, `useWorldAsk.ts` or `WorldView.tsx`. The UI implementer owns them, and will call your new `cancel()` from Escape, submit, a root change and close.

## What to build

1. **T8: request generation.**
   - Each capture and each transcription gets a generation number.
   - `cancel()` is a new function the hook returns. It, a new recording, and the hook's dispose each invalidate the current generation.
   - A transcript (or error) from a stale generation is dropped: no state update and no `onTranscript` call.
   - Starting a new recording while an earlier transcription is in flight invalidates the earlier one, so results can't arrive out of order.
   - Export the hook's return type with `cancel` so the UI can wire it.
2. **T9: mic lifetime.**
   - Dispose, or `cancel()`, during a pending `getUserMedia` marks the start as cancelled. When the stream then arrives, its tracks are stopped at once, and no AudioContext is created or state set.
   - Check the generation after every await in `start`.
   - Track `ended` (an unplugged mic) stops capture and raises this alert: "The microphone was disconnected. Plug it back in, or choose another one in Settings → Voice."
   - Cap recording at 5 minutes. At the cap, stop capture, transcribe what was recorded, and show the note "Recording stopped after 5 minutes. Ask a shorter question, or type it."
   - Use the hook's existing alert/notice mechanism. If there is none, use the closest existing one, and say which in your report.
3. **T10: Groq deadline.**
   - Abort the Groq fetch with an AbortController after 30 s. The deadline covers reading the response body as well as the headers.
   - A timeout surfaces as "Groq took too long to reply. Try again." through the existing error path.
   - The renderer's transcribe call must not hang past the deadline.
   - Clear the timer in every path.

The strings above are the verifier's proposals. Ruling: use them exactly, pending David's sign-off. Keep each in one constant so a change is one line.

**The hook is shared with terminal dictation.** Terminal push-to-talk must behave exactly as before, except that it now also gets the T9 and T10 protections. Run its existing tests unchanged; they must pass.

## Hard limits

- The renderer is ES2020: no `.at`, `findLast` or `replaceAll`.
- Main-process work stays async: no `*Sync`.
- No new MCP tools.
- No process enumeration, and no credential-store reads.
- Never log an API key, a header or an audio payload.
- 100% line, branch and function coverage on changed lines.
- Repo gates are 97/96/95/96, and must never be lowered.
- Tests with fake timers for the deadline and the cap.
- Tests for: the stale generation dropped after cancel; a new recording invalidating the earlier transcription; dispose during a pending getUserMedia stopping the late stream's tracks; track ended; the 5-minute cap; and the 30 s abort while the body is stalled.

## Output

1. Commit on `t18/voice`, with "lumopolis:" messages, LF line endings, and `git commit -F <file>`.
2. Run the three test files, the full `tests/renderer` suite, and `tests/electron/groqTranscription.test.ts`. Run `npm run typecheck` and eslint on the changed files.
3. Write the report to `voice-report.md` in this folder: the commits, a one-line test summary, the exported `cancel()` signature for the UI to call, and any concerns.
4. Return only the status, the commits, the one-line test summary, the `cancel()` signature and any concerns.
