# WP-VOICE report: voice cancellation, mic lifetime and Groq deadline (T8, T9, T10)

Worktree `C:\Users\DavidEngelhart\repos\termpolis-voice`, branch `t18/voice`, base `85d95ec2`.

**Status: DONE_WITH_CONCERNS** (the concerns are below; none blocks the UI wiring).

**Commit:** `b9171c21` lumopolis: voice input gains cancel(), which drops a recording or transcription still in flight, ... and the Groq request is aborted at 30 s even while the body is stalled, with a renderer backstop 5 s later. The commit has 7 files: the 4 sources (one of them the new `src/shared/voiceDeadline.ts`) and the 3 test files.

**For the UI implementer:** `cancel(): void`, exported on `VoiceInputControls` (`cancel: () => void`), from `src/renderer/src/hooks/useVoiceInput.ts`. The hook now declares `VoiceInputControls` as its return type. `cancel()` sets no message and leaves an error that is already showing. To clear that error as well, call `clearError()`.

## Changes, by file

- **`src/shared/voiceDeadline.ts`** (new; not on the owned list, but needed so that main and the renderer share one deadline and one string): `GROQ_DEADLINE_MS = 30_000` and `GROQ_TIMEOUT_MESSAGE`.
- **`src/main/groqTranscription.ts`**
  - `transcribeWithGroq` now owns an `AbortController`, whose `signal` goes to `fetch`.
  - A 30 s deadline timer aborts that controller and rejects with `GROQ_TIMEOUT_MESSAGE`.
  - The fetch, the error-body `res.text()` and the `res.json()` run inside one `exchange()`, which is raced against the deadline. The deadline therefore covers the headers and the body, even if a body stream ignores the signal.
  - If fetch's own AbortError wins the race, it maps to the same message.
  - The timer is cleared in `finally`, on every path.
  - The `voice:transcribe` handler in index.ts is unchanged: its existing `err(e.message)` path already carries the message.
- **`src/renderer/src/lib/voice/voiceEngines.ts`**
  - `ipcTransport` races `window.termpolis.voiceTranscribe` against a renderer backstop. The backstop is `GROQ_DEADLINE_MS + IPC_TRANSCRIBE_GRACE_MS` (35 s; `IPC_TRANSCRIBE_GRACE_MS = 5_000`, exported) and rejects with the same message.
  - The renderer therefore stops waiting even if main never answers. The timer is cleared in `finally`.
- **`src/renderer/src/hooks/useVoiceInput.ts`**
  - **T8, generations:**
    - `captureGenRef` moves on with every `start()`, `cancel()` and `dispose()`.
    - Each transcription carries `transcribeGenRef`'s value at the moment it begins. It is checked after `ensureEngine`, after `engine.transcribe` and in the catch. A stale result makes no state update and no `onTranscript` or sink call; a stale error is dropped the same way.
    - `cancel()` always moves the transcription generation. `start()` and `dispose()` move it only in sink mode (see the Rulings).
    - New `cancel()`:
      - moves both generations, and marks a pending start as cancelled;
      - drops the PCM, without transcribing it;
      - releases the stream, the AudioContext and the cap timer;
      - sets status `idle`, unless an error is showing.
    - New exported `VoiceInputControls` interface.
  - **T9, mic lifetime:**
    - `start()` checks `abandoned()` (a stop flag, or a moved generation) after every await. If a start was abandoned during `getUserMedia`, the late stream's tracks are stopped at once, no AudioContext is created and no state is set.
    - If a start was abandoned during `resume()`, the stream and context are released. `cancel()` and `dispose()` have already done this through the refs, so in that case there is no second cleanup and no state.
    - If the chosen device fails and the start has been abandoned, the hook does not fall back to the default mic.
    - If `getUserMedia` rejects after a cancel or dispose, the hook stays silent.
    - **Unplugged mic:** an `onended` handler on every track calls `micLost()`, but only while listening and only for the current generation. `micLost()` stops capture, drops the audio, sets `errorMsg = MIC_DISCONNECTED_MESSAGE` and status `error`, and refocuses the terminal (in terminal mode). A track whose `readyState` is already `ended` when listening begins is treated the same way. `cleanupCapture` clears `onended` before it stops the tracks.
    - **5-minute cap:** `MAX_RECORDING_MS`. At the cap the hook sets `errorMsg = RECORDING_CAP_MESSAGE`, then calls the current `stop()` through `stopRef`. `stop()` transcribes what was recorded. The cap timer is cleared in `cleanupCapture`.
    - `dispose()` now also sets the cancel flag, moves the capture generation and empties the PCM.
- **Tests:**
  - `tests/renderer/useVoiceInput.test.ts`: +22 tests in a new describe block (24 → 46), and a `beforeEach` reset of the transcribe mock. The existing tests are unchanged.
  - `tests/renderer/voiceEngines.test.ts`: +1 test (the backstop).
  - `tests/electron/groqTranscription.test.ts`: +5 tests (the deadline).

## Scenario rows

| Row | Before | Now |
|---|---|---|
| T8 Late transcript is unguarded and auto-submits | CONFIRMED | **Fixed in the hook.** `cancel()` drops the transcript and its error, with no state change and no delivery. In sink mode a new recording or a dispose drops the earlier transcription too. The Esc path in `WorldAsk.tsx` still has to call `cancel()`: that is the UI implementer's file. |
| T9 Pending start opens mic after unmount; unplugged mic; unbounded PCM | CONFIRMED | **Fixed.** A dispose or cancel during `getUserMedia` stops the late tracks, and no AudioContext is opened. A track ending stops capture and raises the disconnect alert. A recording is capped at 5 minutes and then transcribed, with the note. |
| T10 No deadline on the Groq request | PARTLY | **Fixed.** A 30 s abort covers the headers and the body. The timeout message goes through the existing error path. The renderer backstop is at 35 s. The timer is cleared on every path. |

## Rulings

- **Ruling: terminal parity.** A new `start()`, or `dispose()`, invalidates an earlier in-flight transcription only in sink mode (the Ask bar, DesignStart). In terminal mode only `cancel()` does — why: the brief says terminal push-to-talk must behave exactly as before, and today a terminal clip transcribed while the next recording starts is still typed. Dropping it would lose words the user spoke. An existing test pins this, and it passes on the original hook — cost if wrong: terminal dictation could still type results out of order when two clips overlap. That was already true before this change.
- **Ruling: the notice mechanism.** The hook has no separate notice field, so the cap note uses the existing `errorMsg` (the closest existing mechanism, as the brief asks). The status stays on the normal transcribe path — why: WorldAsk and DesignStart already show `errorMsg` in any status, and adding a field would change the hook's surface for every caller — cost if wrong: in a terminal the cap note is not visible (see the concerns), and the Ask bar shows the note in its red alert style.
- **Ruling: a shared constants file in `src/shared`** — why: the main-process deadline and the renderer backstop must agree, and the timeout string must live in exactly one constant — cost if wrong: one new file outside the owned list. Nothing else imports it.
- **Ruling: the renderer backstop is the deadline plus 5 s** — why: main's own timeout reply should normally arrive first and carry the same message, while the backstop only covers a main process that never answers — cost if wrong: the worst case before the UI recovers is 35 s, not 30 s.
- **Ruling: `cancel()` leaves `errorMsg` alone** — why: it is "drop what is in flight, silently". An error the user is reading should not vanish because they pressed Esc, and the UI can call `clearError()` — cost if wrong: the UI implementer needs one extra call.
- **Ruling: a mic that ends drops its audio and does not transcribe it** — why: the brief says to "stop capture and raise the alert", and a clip cut off mid-word would be asked as a question in the Ask bar — cost if wrong: the user loses the part that was already said and must speak it again.

## Tests

The environment for every run: `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH="/c/Program Files/Git/cmd:$PATH"`.

- `npx vitest run tests/renderer/useVoiceInput.test.ts tests/renderer/voiceEngines.test.ts tests/electron/groqTranscription.test.ts`: **84 passed (84)**, in 3 files.
- `npx vitest run tests/renderer tests/electron/groqTranscription.test.ts --maxWorkers=4`: **180 files passed, 5140 tests passed (5140)**. That includes the existing terminal-dictation tests, which are unchanged.
- **Coverage of the changed files:**
  - The command was the same 3 files with `--coverage` and an explicit `--coverage.include` for each changed source. `hooks/` is not in the config's include list, so the hook had to be named.
  - Every changed line, branch and function is covered. A script mapped every uncovered v8 item against `git diff -U0 HEAD`, and none fell on a changed line.
  - File totals:
    - `useVoiceInput.ts`: 100% lines and 90% branches. The uncovered branches are on lines that were there before.
    - `groqTranscription.ts`: 100% lines and 91.5% branches. Its uncovered branches (lines 44, 106, 169, 184) are also on old lines.
- **Mutation check:** I copied the original sources from `HEAD` aside (no stash) and ran the new tests against them.
  - 20 of the 22 new hook tests fail on the original hook. The 2 that pass pin behaviour that must not change: the terminal-parity test (a terminal still gets the earlier clip) and the existing "mic blocked" message path.
  - The new groq and backstop tests fail on the original sources.
- `npx eslint` on the 4 sources and 3 test files: exit 0.
- `npm run typecheck`: exit 0.

## Wording (all new, pending David's sign-off; each string is in one constant)

| Old → new | Constant | Reason |
|---|---|---|
| (none) → "The microphone was disconnected. Plug it back in, or choose another one in Settings → Voice." | `MIC_DISCONNECTED_MESSAGE`, useVoiceInput.ts | T9, track ended. The verifier's proposal, used verbatim. |
| (none) → "Recording stopped after 5 minutes. Ask a shorter question, or type it." | `RECORDING_CAP_MESSAGE`, useVoiceInput.ts | T9, the duration cap. Verbatim. |
| (none) → "Groq took too long to reply. Try again." | `GROQ_TIMEOUT_MESSAGE`, src/shared/voiceDeadline.ts | T10, the deadline (main and the renderer backstop). Verbatim. |

No existing string changed.

## Concerns

1. **The cap note is invisible in terminals.** `TerminalPane` (`TerminalPane/TerminalPane.tsx:2369`) shows `errorMsg` only when `status === 'error'`. After the cap, the transcription succeeds and the status returns to `idle`, so the note never shows there. It does show in WorldAsk and DesignStart. The fix belongs in TerminalPane (show `errorMsg` in any status) or in a dedicated `notice` field. Both are outside this WP.
2. **The note shows in alert style in the Ask bar.** It is informational, but `errorMsg` renders with `role=alert` in red. A `notice` field would let the UI style it softly. Tell me if you want that added to the hook.
3. **A pre-existing terminal-mode race, left as it was (by the parity ruling).** In terminal mode, an earlier clip's transcription that finishes during a second recording still sets status `idle` over `listening`, and terminal results can still arrive out of order. Fixing either would change terminal behaviour, which the brief forbids.
4. **DesignStart changes too.** It also uses sink mode, so it now gets the new invalidation: a new recording, or unmounting, drops an earlier in-flight transcript. I believe this is the intended behaviour, but it is a change.
5. **The UI wiring is still to do.** T8's Esc-during-transcription path in `WorldAsk.tsx` (lines 132-137) has to call `cancel()`, and the UI may want `clearError()` too. A typed question and a project switch should probably call `cancel()` as well.
6. **I added a test-isolation fix.** The new describe block's `beforeEach` now runs `mockReset` and re-defaults the shared transcribe mock, because `mockClear` keeps queued once-implementations and a test that failed early leaked them into the next one. This is inside my own new block only.

## Fix round 1

**Status: DONE_WITH_CONCERNS.** Commit `9ffe9158` on `t18/voice`, on top of `b9171c21`. Not rebased, and no stash used.

### What changed

- **I1: the hook has a separate notice now.**
  - `src/renderer/src/hooks/useVoiceInput.ts`: `VoiceInputControls` gains `notice: string | null`.
  - Only the 5-minute cap writes it (`setNotice(RECORDING_CAP_MESSAGE)`). The cap no longer touches `errorMsg`.
  - `start()` clears it as it begins, before the mic-support check, so even a start that fails clears an old note. `cancel()` clears it too (M6).
  - `errorMsg` is unchanged for every real error.
- **I1, TerminalPane.**
  - `src/renderer/src/components/TerminalPane/TerminalPane.tsx`: a 3-line hunk in the mic toolbar (`top-1.5 right-8`), just before the Voice button.
  - It renders `voice.notice`, whatever the status, as a small grey `role="status"` chip (`data-testid="voice-notice"`), styled like the other quiet labels there. The error bar is untouched.
- **I1, DesignStart.**
  - `src/renderer/src/components/World/DesignStart.tsx`: a 1-line change. Under the existing mic error line it adds `{mic.notice && <p role="status" className="text-xs text-[#9ca3af]">{mic.notice}</p>}`, the same quiet grey as the dialog's other notes.
  - No live brief claims this file. Its only voice test lives in `tests/renderer/world/WorldHome.test.tsx`, whose hook mock gains `notice`.
- **M1 (sink-mode focus).** The three `focusActiveTerminal()` calls in `stop()` now run only without a sink, as `micLost` already did. A stop in the Ask bar or DesignStart (during start-up, with no audio, or with silence) no longer moves focus to the terminal behind it.
  - **Deferred:** queueing a start that is requested while an abandoned start is still draining. It needs a pending-start state machine, and the reviewer marked it optional.
- **M2 (test gaps).**
  - Under fake timers, `vi.getTimerCount() === 0` is now asserted after `cancel()`, after the track's `onended` and after an unmount while listening.
  - The test for a cancel during `resume()` now spies on `FakeAudioContext.prototype.close`. The context closes exactly once, and the start's own teardown does not close it again.
- **M5 and M6 are fixed by the notice change.**
  - **M5:** the cap note is no longer an `errorMsg`, so it never renders as a red `role="alert"`. It is a quiet `role="status"` in TerminalPane and DesignStart, and in WorldAsk once UI adds the line below.
  - **M6:** `cancel()` clears `notice` (tested: the cap fires, then cancel during the transcription; the note goes and the late transcript is dropped). A real error still survives `cancel()`, as ruled.

### For UI (`WorldAsk.tsx`, t12/ui)

**Status:** WorldAsk shows `mic.errorMsg` only, at `WorldAsk.tsx:246-248`. Since this round, the cap no longer goes through `errorMsg`, so **until UI adds the line below, the Ask bar shows no cap note at all.** The cap itself is unaffected: the recording still stops and its text is still asked.

**The change:** add one line straight after the `mic.errorMsg` block (after line 248):

```tsx
      {mic.notice && <div role="status" className="max-w-full text-xs text-[#9ca3af]">{mic.notice}</div>}
```

**Tests:** any WorldAsk test that mocks `useVoiceInput` should add `notice: null` to the mock's return.

### Minors deferred, with reasons

- **M1's optional queued start:** deferred, as above. Only the focus part was a defect.
- **M3 (the terminal status clobber):** deferred. It is pre-existing, the parity rule keeps terminal behaviour as it was, and the reviewer judged it out of scope. A status-only follow-up is possible: skip the `setStatus` while `listeningRef || startingRef`.
- **M4 (terminal dispose and a new recording do not invalidate):** no change. It is the parity ruling, and a test pins it. Per the reviewer, the coordinator should acknowledge it explicitly, because brief item 1 has no terminal exemption.
- **M7 (the 30 s deadline against a 5-minute upload on a slow uplink):** deferred. This is David's call: both values come from the brief. The options are a deadline that scales with the payload, a shorter cap, or keeping the PCM so a retry can resend it.

### Tests (fix round 1)

The environment for every run: `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER; export PATH="/c/Program Files/Git/cmd:$PATH"`.

- **The covering suites, with v8 coverage:**
  - The suites: `useVoiceInput`, `voiceEngines`, `groqTranscription`, `TerminalPane`, `TerminalPaneCoverage` and `WorldHome` (DesignStart).
  - The command was `npx vitest run <those 6> --maxWorkers=4 --coverage`, with an explicit `--coverage.include` for each changed source.
  - Result: **6 files, 534/534 passed.**
  - A script mapped the uncovered v8 items onto `git diff -U0 HEAD`. **No uncovered statement, branch or function falls on a changed line**: 14 changed lines in the hook, 3 in TerminalPane and 1 in DesignStart. The line totals are 100% for `useVoiceInput.ts` and 95.85% for `TerminalPane.tsx`; the uncovered TerminalPane lines are old ones.
- **Every test file that uses the hook or its surfaces:** 10 files, **725/725 passed**. They are TerminalPane x2, worldIpc, useVoiceInput, AppWorld, useWorldAsk, WorldAsk, WorldHome, WorldViewAsk and WorldViewSources.
- **New tests:** +6 in the hook (46 → 52, and the 2 cap tests now also assert the notice and its clearing), +1 in TerminalPane and +1 in DesignStart. Among them:
  - the cap ends `idle` with the note shown (in a terminal and in a sink), and the next `start()` clears it;
  - cancel after the cap clears the note;
  - a failed start clears the note;
  - the cap timer is gone after a cancel, an unplug or an unmount (3 tests);
  - a stop in sink mode never moves focus to the terminal;
  - TerminalPane, end to end through the real hook: after the cap, the shell's confirm bar holds the text, the status is idle, the quiet note shows and the error bar does not, and the next click clears the note;
  - DesignStart shows the note as a status, not an alert.
- **Mutation check.** The new sources were copied aside, `git show HEAD:<file>` was swapped in, the tests were run, and the copies were put back. No stash was used.
  - **7 tests fail on the old code:** the cap note ×2, cancel clears the note, a failed start clears the note, the sink-mode focus test, DesignStart and TerminalPane.
  - The M2 hardening tests pass on both versions, as intended: they pin code that was already correct.
- `npx eslint` on the 3 sources and 3 test files: 0 errors. TerminalPane's 5 warnings are older lines away from this hunk.
- `npm run typecheck`: exit 0.

### Wording

- **New strings:** none. The cap note is the same `RECORDING_CAP_MESSAGE` as before, now shown through `notice`.
- **The cap note changes in two ways:**
  - **Style:** quiet grey, not red; `role="status"`, not `role="alert"`.
  - **Where it shows:** TerminalPane, where it was not shown before, and DesignStart.
- Still pending David's sign-off, as before.

### Concerns (round 1)

1. **The Ask bar shows no cap note until UI makes the change under "For UI".** The bar has never shown the note quietly: before this round it showed in red as an error, and now nothing shows. Please forward the line to UI.
2. **DesignStart's surface test uses a mocked hook.** `WorldHome.test.tsx` mocks `useVoiceInput` for the whole file, so the DesignStart test sets `notice` on the mock. What it proves is that DesignStart renders the note quietly. That the real hook ends idle with the note, and that the next `start()` clears it, is proven in the hook tests and end to end in TerminalPane.
3. **Two files outside my owned list:** TerminalPane.tsx (coordinator's ruling) and DesignStart.tsx (no brief claims it). Both hunks are minimal and named here.
