# Independent review: guided tours, spoken answers and voice input

Codex ran this on david-linux on 2026-11-23, against 5838418f, read-only.

**Status: UNVERIFIED.** Confirm every finding against the code before fixing anything.

## Findings

| # | Severity | Location | Trigger and visible effect | Fix |
|---|---|---|---|---|
| T1 | Important | `src/main/world/compile.ts:441`, `src/renderer/src/world/engine/threeRenderer.ts:1386` | Start **How it fits together** in 3D. Every stop names a district, but camera framing resolves only buildings, externals and edges. The captions advance while the camera stays on its previous view. A step whose targets are all absent from the scene takes the same no-shot path and still shows its caption. | Frame district bounds explicitly. Resolve targets before each step, and skip or mark stops that are unavailable. |
| T2 | Important | `src/renderer/src/world/engine/createWorldViewer.ts:608`, `:660`, `:686` | Let a tour finish, or reload the world after its caption appears. When the tour completes, its final caption and highlight stay on screen. A reload invalidates the loop, but the tour already cleared `selection`, so the card refresh skips the caption. A same-project reload without a re-layout can let an in-flight camera move finish at the old coordinates. | The tour owns its caption, highlight and camera flight, and releases them on finish, cancel, replacement and disposal. Stop the flight before loading the new scene. |
| T3 | Important | `WorldToolbar.tsx:254`, `WorldView.tsx:501`, `:571`, `:587`, `src/world-export/controls.ts:414`, `:442` | There is no way to pause, go back or skip ahead: both 3D surfaces offer only start and reset. Switching to 2D mid-tour pauses rendering, so a pending flight can hold the tour open until 3D returns. If the tour is in its dwell timer at that moment, it can write the next caption over the 2D view. Starting a tour in the pane's 2D mode only clears the card. | Add play, pause, resume, next and previous controls. Cancel the 3D tour on a mode change. Show the export's ordered caption list in the pane's 2D mode. |
| T4 | Important | `useWorldAsk.ts:104`, `:193`, `:209`, `WorldAsk.tsx:130` | Escape during an answer tour, or closing the answer while its tour runs. While speech is active, Escape is consumed without stopping playback. Without speech, Escape resets the camera, but the sentence timers can still start another action. Closing the answer clears those timers but leaves the current viewer action running. Sentence timers also start new action batches without waiting for the previous tour, so a later sentence's actions can cut off earlier stops. | Use one cancellation path for speech, reveal timers and viewer playback. Sequence sentence actions against tour completion. |
| T5 | Important | `createWorldViewer.ts:613`, `:619`, `WorldCard.tsx:215`, `controls.ts:259`, `:369` | A 3D tour with reduced motion on: the engine removes both flights and the reading delay, so each caption is replaced before it can be read. At either motion setting, the changing caption has no live region, in the pane or in the export. | Keep reading time, or manual advancing, independent of animation. Update a persistent polite live region with the step number and caption. |
| T6 | Important | `WorldAsk.tsx:102`, `:113`, `WorldView.tsx:393` | Spoken answers on, and the speech backend never emits `end` or `error`, including a long utterance that stalls. The whole answer is one unbounded utterance, and `speaking` stays true, which holds back watched world updates. If the constructor or `speak()` throws synchronously, the exception escapes the effect. A voice that becomes available late gets no retry. | Guard both speech APIs, catch startup failures, split the text into bounded chunks, and add a watchdog that always clears the busy state. |
| T7 | Important | `WorldAsk.tsx:45`, `:54`, `:107`, `:127` | Hide the app or switch projects while an answer is being read. The speech effect has no cleanup for visibility or project change. On pane close or Escape, the only stop request is `speechSynthesis.cancel()`. | Stop speech on visibility loss, project change and unmount, and invalidate the speech generation before cancelling. |
| T8 | Important | `useVoiceInput.ts:131`, `:211`, `:325`, `WorldAsk.tsx:61`, `:132`, `voiceEngines.ts:34` | Stop recording, then press Escape, switch projects, type a new question or close the pane before Groq replies. The transcript callback is unguarded and auto-submits, so a late result can replace newer work, submit against the new project, or start a request after unmount. Starting another recording during transcription lets results arrive out of order. | Give capture and transcription a request generation. Invalidate it on cancel, new input, project change and disposal, and check it before updating state or submitting. |
| T9 | Important | `useVoiceInput.ts:233`, `:260`, `:282`, `:325` | Close the pane while mic permission is pending, then grant it: the pending start can still open the mic after unmount. Unplug a live mic: no track `ended` handler, so the UI stays in listening. PCM accumulates with no duration limit. | Check the capture generation after each await and stop late streams. Handle track end and visibility loss. Cap recording duration. |
| T10 | Important | `src/main/groqTranscription.ts:105`, `useVoiceInput.ts:131` | The Groq request or response body stalls. There is no deadline, so the mic keeps pulsing in `transcribing`. | Apply an abort deadline that covers reading the body, show a timeout the person can retry, and suppress late results. |
| T11 | Minor | `WorldAsk.tsx:59`, `:208`, `:224`, `TerminalPane.tsx:1402` | The push-to-talk shortcut does nothing while the Ask field has focus. | Add a pane-scoped shortcut with editable-target and IME guards, or document the mic button as the keyboard way in. |
| T12 | Minor | `createWorldViewer.ts:582`, `:785`, `actionQueue.ts:18`, `controls.ts:436`, `:501`, `boot.ts:83` | Dispose during a tour dwell: the timer survives until it fires (the generation guard stops further steps). An export boot failure after building the page removes the page but leaves document keydown, window resize and resize observers attached. | Use cancellable waits. Give the export page a disposer, and call it on boot failure. |

## Defences Codex confirmed

- **Tours.**
  - The compiler builds district stops for "How it fits together" and alternates building and connection stops for "Follow a request".
  - Validation rejects unknown tour ids.
  - Ask action parsing filters invalid ids and caps the number of steps.
- **Normal 3D playback.**
  - Captions are escaped.
  - The camera frames each stop and waits 1.4 s after arriving.
  - A second tour invalidates the first.
  - Escape resets to the overview.
  - Pane close unmounts the viewer cleanly.
- **Speech.**
  - It is opt-in and reads the answer once, with the evidence markers removed.
  - A missing synthesizer leaves the written answer.
  - `end` and `error` clear the state for the current utterance only.
  - Unmount cancels speech.
- **Capture.**
  - It retries with the default mic if the configured one fails.
  - A denied permission and a missing device both raise a visible alert.
  - Silence and filler words are filtered out.
  - Normal cleanup stops the tracks.
- **Export.**
  - It uses the same 3D engine and shows an ordered caption list in 2D.
  - Ask in the export is offline search only.
  - The ES2020 export bundle passed the checker. Its six `.at()` calls are Three.js `Ray.at()`.

Speech and mic failure paths were traced in code. They were not tried on real devices.
