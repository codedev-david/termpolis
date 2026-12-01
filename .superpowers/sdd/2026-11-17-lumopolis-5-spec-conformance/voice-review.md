# WP-VOICE review: voice cancellation, mic lifetime and Groq deadline (T8, T9, T10)

Reviewed `85d95ec2..b9171c21` on `t18/voice`, worktree `C:\Users\DavidEngelhart\repos\termpolis-voice`. Read-only: nothing stashed, checked out or committed.

Line numbers are at `b9171c21`.

## What I ran myself

- I ran the 3 owned test files with v8 coverage on the 4 changed sources: **84/84 passed**.
- A script mapped every uncovered v8 statement, branch and function onto `git diff -U0 85d95ec2 b9171c21`. **None falls on a changed line.**
  - `voiceEngines.ts` and `voiceDeadline.ts` are fully covered.
  - `useVoiceInput.ts` has uncovered items only at old lines: 40, 41, 152, 160, 194, 197, 229, 269, 285, 328 and 403.
  - `groqTranscription.ts` has uncovered items only at old lines: 44, 106, 169 and 184.
- I ran the consumer suites: `WorldAsk`, `WorldViewAsk`, `WorldHome`, and the terminal and voice suites in `tests/renderer`. **6 files, 257/257 passed.**
- `eslint` on the 7 changed files exited 0. `npm run typecheck` (node, web and test) exited 0.
- Line endings are LF. The existing hook tests are unchanged: the diff touches only the import line and adds a new describe block at the end.

## Spec compliance

| # | Requirement (brief / binding constraint) | Verdict | Evidence |
|---|---|---|---|
| 1 | Each capture and each transcription has a generation | Met | `captureGenRef` and `transcribeGenRef` (`useVoiceInput.ts:117-118`). `transcribe(pcm, gen)` checks at `:175`, `:177` and `:209`. |
| 2 | `cancel()` is exported and invalidates the current generation | Met | `:413-421`, plus `VoiceInputControls.cancel` (`:33`). It moves both generations. |
| 3 | A new recording invalidates an earlier in-flight transcription (no out-of-order results) | Met for sink mode. Deliberately not met for the terminal (ruling). | `:271` runs only with a sink. See M4. Defensible under "terminal must behave exactly as before", since T8 is not one of the protections the brief extends to the terminal. |
| 4 | dispose invalidates | Met for sink mode. The terminal keeps delivering a late clip (ruling). | `:423-432`. See M4. |
| 5 | A stale transcript or error causes no state update and no `onTranscript` call | Met | `:175`, `:177`, `:209`. Tests: cancel drops the transcript, cancel drops the error, cancel right after `stop()`. |
| 6 | Dispose or cancel during a pending getUserMedia: tracks stopped at once, no AudioContext, no state | Met | `:313-318`, `:382-386`, `:304-308` (no fallback to the default mic). Tests count AudioContexts (`contextsMade === 0`). |
| 7 | The generation is checked after every await in `start` | Met | The awaits are the chosen-device gUM, the fallback gUM and `resume()`. They are checked at `:304`, `:313`, `:333` and in the catch at `:382`. Code after `:333` is synchronous. |
| 8 | Track `ended` stops capture and raises the disconnect alert | Met | `onended` is set at `:366-370`. The case where the track has already ended is handled at `:379`. `micLost` is at `:259-266`. `cleanupCapture` nulls `onended` before `stop()` (`:137`). |
| 9 | 5-minute cap: stop, transcribe what was recorded, show the note | Partly met | The stop and the transcription work (`:372-376`). **The note is never visible in terminal dictation** (I1). It shows in the Ask bar and DesignStart. |
| 10 | Use the existing alert/notice mechanism and name it | Met | `errorMsg`, named in the report's Rulings. |
| 11 | Groq aborted at 30 s, covering headers and body, even when the body stalls | Met | `groqTranscription.ts`: `AbortController` plus a `Promise.race` of `exchange()` against `deadline`. The test stalls `json()` while ignoring the signal. |
| 12 | Timeout uses "Groq took too long to reply. Try again." through the existing error path | Met | `GROQ_TIMEOUT_MESSAGE`. When fetch's own AbortError wins the race, it is mapped to the same message. `index.ts:1643` still runs `err(e.message)` unchanged. |
| 13 | The renderer gives up via a 35 s backstop | Met | `voiceEngines.ts`: `GROQ_DEADLINE_MS + IPC_TRANSCRIBE_GRACE_MS`. |
| 14 | Timers cleared on every path | Met | Groq: `finally`. Backstop: `finally`. Cap timer: `cleanupCapture` (`:130-133`), which `stop`, `cancel`, `micLost`, `dispose` and the start teardown paths all reach. Only the `stop()` path is pinned by a test (M2). |
| 15 | Mic released on every path; no AudioContext leak | Met | Cancel or dispose during `resume()` close the context through the refs (`:136`), and the start's own teardown then skips its second cleanup (`:335`). The outer catch's superseded branch can only be reached from a gUM throw, when nothing is open. |
| 16 | Terminal dictation does not regress; existing tests unchanged and passing | Met | The terminal never calls `cancel()`. `start` and `dispose` leave `transcribeGenRef` alone without a sink. The parity test passes on both the old and new hooks. The PTT hold path past the cap is safe: key-up calls `stop()`, which is a no-op. |
| 17 | Renderer ES2020 | Met | No `.at`, `findLast` or `replaceAll`. Numeric separators have precedent in the renderer (`FileDiffModal.tsx:18`), and `tsconfig.web.json` compiles to ES2020. |
| 18 | Main async only; no `*Sync` | Met | Nothing added in main except the deadline. `index.ts` is untouched. |
| 19 | No process enumeration or credential reads; Groq key handling unchanged; nothing logged | Met | The Authorization header is byte-identical. No logging was added. `getGroqKey` is untouched. |
| 20 | 100% line, branch and function coverage on changed lines; gates never lowered | Met | Verified independently (above). |
| 21 | Strings verbatim, one constant each | Met | See "New strings". |
| 22 | Required tests: stale after cancel, new recording invalidates, dispose during gUM, track ended, 5-min cap, 30 s abort while the body stalls | Met | All present. The fake-timer tests enable fake timers before the timers are created and use `advanceTimersByTimeAsync`, so microtasks flush between timers and the order is realistic. |

## Findings

### Critical

None.

### Important

**I1. The 5-minute cap note is never shown in terminal dictation (report concern 1, judged a real spec gap).**
- **Where:** `src/renderer/src/components/TerminalPane/TerminalPane.tsx:2369` renders `voice.errorMsg` only when `voice.status === 'error'`. In the hook, `useVoiceInput.ts:374` sets the note, and the transcription that follows ends in `idle` (`:206`).
- **Trigger:** a terminal recording reaches `MAX_RECORDING_MS`, for example a hands-free tap-to-talk left running.
- **Effect:** the recording stops and its text is typed with no explanation. Brief item 2 ("show the note") is unmet on one of the three surfaces.
- **Fix:** this is outside WP-VOICE's owned files, so the controller has to route it. Either:
  - TerminalPane renders the note whenever `voice.errorMsg === RECORDING_CAP_MESSAGE`, whatever the status (a one-line change); or, better,
  - the hook gains a separate `notice: string | null` that the cap writes, cleared on `start()`. Each surface renders it in a quiet style. This also fixes M5 and M6.
- **Merge:** this does not block merging the hook, but it has to land before the release.

### Minor

**M1. After `cancel()` during a pending getUserMedia, the mic button does nothing until the OS answers.**
- **Where:** `useVoiceInput.ts:416` sets `cancelStartRef` but leaves `startingRef` true, so `toggle()` (`:397-400`) routes to `stop()`. Stop's early path (`:218-222`) then calls `focusActiveTerminal()` even in sink mode.
- **Trigger:** on macOS's first-run permission prompt, the person presses Esc in the Ask bar and clicks the mic again before answering the prompt.
- **Effect:** the click does nothing visible, and focus moves to the terminal behind Lumopolis. The cancel itself is still correct: the late stream is stopped when it arrives. Keeping `startingRef` true is the right call, because the abandoned start's teardown writes `startingRef` and `cancelStartRef`, and a concurrent new start would be clobbered.
- **Fix:**
  - Guard the three `focusActiveTerminal()` calls in `stop()` (`:221`, `:231`, `:247`) with `!sinkRef.current`, as `micLost` already does (this part is pre-existing).
  - Optionally, remember a start that was requested while an abandoned start drains, and run it when the drain finishes.

**M2. Test gaps on two binding constraints (the code is correct; nothing pins it).**
- **Where:** `tests/renderer/useVoiceInput.test.ts`.
  - The cap-timer cleanup is asserted only for `stop()` ("a recording stopped before the cap leaves no cap timer behind"). It is not asserted for `cancel()`, `micLost()` or `dispose()`.
  - "cancel() during AudioContext.resume()" asserts `track.stop` and `createdProcessor === null`, but never that the context was closed.
- **Effect:** a refactor that moves the cap timer out of `cleanupCapture`, or skips the close on the superseded `resume()` path, would leak a timer or an AudioContext and stay green.
- **Fix:**
  - Under fake timers, assert `vi.getTimerCount() === 0` after `cancel()`, after `track.onended()`, and after `unmount()` while listening.
  - Spy on `FakeAudioContext.prototype.close` in the resume-cancel test.

**M3. Pre-existing terminal status clobber (report concern 3, correctly out of scope).**
- **Where:** `useVoiceInput.ts:197`, `:202`, `:206` and `:211`.
- **Trigger:** in the terminal, an earlier clip's transcription settles while a second recording is live.
- **Effect:** the status becomes `idle` or `error` over a live mic, and the pane shows "Voice" while it is still recording. The 5-minute cap now bounds this.
- **Fix (follow-up):** skip those `setStatus` calls while `listeningRef.current || startingRef.current`. That changes only the indicator, not what is typed, so it would not break parity. Leaving it out of this WP is correct under the brief's parity rule.

**M4. In the terminal, dispose and a new recording do not invalidate an in-flight transcription (a deviation from brief item 1; ruling accepted).**
- **Where:** `useVoiceInput.ts:271` and `:425`.
- **Effect:** a clip transcribed after its pane closes is still sent to `writeToTerminal` for a terminal id that no longer exists, and terminal clips can still arrive out of order (pre-existing).
- **Fix:** none required. The ruling is recorded and pinned by a test. The controller should acknowledge the deviation explicitly, since the brief's item 1 is worded without a terminal exemption.

**M5. The cap note renders as a red `role="alert"` in the Ask bar and DesignStart (report concern 2: UI follow-up, not a hook defect).**
- **Where:** `WorldAsk.tsx:246-247` and `DesignStart.tsx:90`.
- **Effect:** informational text is announced assertively and styled as an error while the answer runs.
- **Fix:** the `notice` field from I1, rendered in the quiet note style. Otherwise the UI implementer restyles it when `errorMsg === RECORDING_CAP_MESSAGE`.

**M6. The cap note survives `cancel()`.**
- **Where:** `useVoiceInput.ts:420`. This follows the "cancel leaves errorMsg alone" ruling.
- **Trigger:** the cap fires, then the person presses Esc during the transcription.
- **Effect:** "Recording stopped after 5 minutes..." stays on show although nothing will be asked.
- **Fix:** the UI calls `clearError()` on Esc when no real error is showing, or a hook `notice` (I1) is cleared by `cancel()`.

**M7. The fixed 30 s deadline can fail every capped recording on a slow uplink.**
- **Where:** `src/shared/voiceDeadline.ts:5`, together with `MAX_RECORDING_MS`.
- **Trigger:** a 5-minute recording is about 9.6 MB of WAV. On an uplink below about 2.6 Mbit/s (hotel Wi-Fi, a tethered phone), the upload alone takes more than 30 s.
- **Effect:** "Groq took too long to reply. Try again." appears, but the audio has already been dropped, so "Try again" means speaking all 5 minutes again. Both values come from the brief, so this is a design note rather than an implementation defect.
- **Fix (David's call):** one of:
  - scale the deadline with the payload (for example 30 s plus 1 s per 250 KB);
  - shorten the cap;
  - keep the last PCM so a retry resends it.

### Report concerns 1–5, judged

| # | Concern | Judgement |
|---|---|---|
| 1 | Cap note invisible in terminals | **A real gap in a brief requirement**, but the fix belongs in TerminalPane, outside the owned files. Route it (I1). |
| 2 | Note in alert style | Out of scope for the hook. A UI follow-up, best solved by a `notice` field (M5). |
| 3 | Pre-existing terminal race | **Correctly out of scope** under the parity rule. A status-only follow-up is available that keeps parity (M3). |
| 4 | DesignStart now drops late transcripts | **Correct and intended.** DesignStart is a sink, and a late description after unmount or a new recording is the same class of bug as T8. |
| 5 | UI wiring still to do | **Correctly out of scope.** The brief assigns `WorldAsk.tsx` to the UI implementer. The `cancel()` signature it needs, `cancel: () => void` on `VoiceInputControls`, is exported and documented. |

The report's concern 6 (the `mockReset` in the new block's `beforeEach`) is sound. It stays inside the new describe block, and the outer `beforeEach` still resets `inputDeviceId` and the globals.

## Races checked with no defect found

- **Stop, cancel, the cap, unplug and dispose against each other:** `stop()` clears `listeningRef` and calls `cleanupCapture()` synchronously, before any await. That clears the cap timer and nulls `onended`, so no second stop or `micLost` can follow.
- **The cap firing after a cancel:** impossible. The timer is cleared in `cleanupCapture`.
- **Unplug during `resume()`:** caught by the `readyState === 'ended'` check after the handler is attached (`:379`).
- **An `ended` event from an earlier recording's track:** ignored. Its handler was nulled in cleanup and is also generation-checked (`:368`). There is a test for this.
- **A late transcription after `cancel()`, `dispose()` (sink mode) or a new sink recording:** checked after `ensureEngine`, after `engine.transcribe` and in the catch. Everything after `:177` is synchronous.
- **Cancel between `stop()` and the first await of `transcribe`:** the audio never reaches Groq. There is a test for this.
- **Groq:**
  - When the deadline wins, the later rejection of `exchange()` is already handled by `Promise.race`, so there is no unhandled rejection.
  - When `exchange()` wins, the timer is cleared and `deadline` never settles.
  - The WAV and multipart encoding run before the timer exists, so a throw there leaks nothing.
- **Backstop:** the same pattern as Groq, and clean.
- **Fake timers:**
  - Every fake-timer test enables fake timers before the code under test creates its timers.
  - Each advances with `advanceTimersByTimeAsync`, which flushes microtasks between timers.
  - The deadline test pins both sides of the boundary (29 999 ms and 30 000 ms).
  - None of them hides an ordering bug that I could construct.

## New strings (all need David's sign-off; each is in one constant)

1. `MIC_DISCONNECTED_MESSAGE` (`useVoiceInput.ts:17`): "The microphone was disconnected. Plug it back in, or choose another one in Settings → Voice."
2. `RECORDING_CAP_MESSAGE` (`useVoiceInput.ts:19`): "Recording stopped after 5 minutes. Ask a shorter question, or type it."
3. `GROQ_TIMEOUT_MESSAGE` (`src/shared/voiceDeadline.ts:8`): "Groq took too long to reply. Try again."

No existing string changed. I found no other new user-facing text.

## Verdict

**Spec compliance: PASS WITH ONE ROUTED GAP.** The cap note is not visible in terminals (I1); the fix is outside the owned files. The terminal-mode exemption from T8 is an accepted ruling.

**Task quality: APPROVED.** The generation logic, mic release and timer cleanup hold on every path I traced. Coverage on the changed lines is 100%, verified independently. The minor findings are test hardening and follow-ups.

Counts: Critical 0, Important 1, Minor 7.
