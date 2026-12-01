# UI tours and speech follow-up: review

Diff: 6e89c531..44fbfbbd on t12/ui (worktree `repos/termpolis-ui`). The commits are 61d5d657 T3, 64457c9c T4, 3a96de4d T6, d49db867 T7, 2b2be084 T8 and 44fbfbbd (the notice line).
Requirements: the T3, T4, T6, T7 and T8 rows of `codex-review-tours-voice-verified.md`, plus `global-constraints.md`.
This review was read-only. No edits, commits or stashes were made in the worktree.

## What I ran

- **Targeted vitest:** `WorldAsk`, `useWorldAsk` and `cards`. All 3 files and 177 tests passed.
- **All of `tests/renderer/world/` with scoped coverage**, limited to WorldAsk.tsx, useWorldAsk.ts, engine/cards.ts and WorldView.tsx. 44 files and 1042 tests passed, with 100% statements, branches, functions and lines (1229/761/280/902). Running only the three Ask files leaves WorldView at 91.5%, because its tests live in WorldView*.test.tsx. That is expected and is not a gap.
- **A node probe** of `speechPieces` and `pieceBudget`, using the exact logic from WorldAsk.tsx:52-70. Results below.
- **ES2020 scan** of the added lines: no `.at(`, `findLast`, `replaceAll`, `Intl.Segmenter`, `structuredClone` or logical assignment operators. The `(?<=[.!?]) ` lookbehind is ES2018, so it is allowed.
- **Voice branch check:** 9ffe9158 (t18/voice) is not an ancestor of the t12/ui head. On this branch `mic.cancel` and `mic.notice` therefore resolve to `undefined` through the optional casts, and the T8 path is only exercised by the test doubles.

## Spec compliance by row

### T3: the 2D switch and the tour in 2D. Met.

- `onMap2d` (WorldView.tsx:585) clears the card, then calls `viewer?.cancelActions()`, then switches. `cancelActions` is `queue.cancel(); tourToken++; r3?.stopPulses()`, so a queued tour, a dwelling tour step and the pulses all stop.
- Stopping the rig flight is WP2's job, as the row says.
- In 2D, or with no viewer, `onTour` shows the caption list through the shared `tourCard` (engine/cards.ts). Its title and captions are escaped.
- One deviation: the export keeps its own verbatim copy, `src/world-export/controls.ts:159-160`, instead of importing the shared one (see M4). The row asked for one copy.
- The 2D card reuses the export's wording, which is already on David's sign-off list.
- Play/pause is post-2.0 and `setFlat` is EXP's, both as the row allows.

### T4: stop(), Esc and sequenced actions. Met.

- `stop()` is `stopTour` plus reveal-all. `stopTour` is `cancelActions` when a tour is playing, then `clearTimers`, and `clearTimers` bumps `playGen` and sets `playing` false. `stop()` is called from dismiss, Esc and the root change. `ask` does its own `cancelCurrent`, `clearTimers` and `cancelActions`.
- Esc computes `used = thinking || speaking || playing || micBusy`, then calls hush, stop, cancel and dropMic, refocuses only when `used` is true, and returns `used`. WorldView stops its own Esc chain when that returns true. This is correct.
- **Sequencing:** sentence i+1's `play()` is chained on sentence i's promise, and every link is guarded by `playGen.current === gen`. After a stop, close, new ask, replay or root change, no queued play starts.
- The row relies on WP2 making `play` bump `tourToken`. The implementer flagged this; it is outside this diff.

### T6: speech robustness. Partly met.

- The utterance constructor and `speak()` are wrapped in try/catch, and a throw calls `end()`, which hushes.
- Pieces are at most 220 characters, split at sentence ends, then at spaces, then hard-cut.
- Each piece gets its own watchdog, set before `synth.speak`, that calls `end()`. `end()` hushes: it bumps `speechGen`, cancels, and sets `speaking` false. So `speaking` always clears, even on Linux Chromium where `onend` never fires.
- `say(i)` is guarded by `speechGen.current !== gen || i !== at + 1`, so the `onend` or `onerror` that `cancel()` fires cannot start the next piece.
- **Gaps:**
  - **I1:** the watchdog budget counts words, so it cuts real speech in CJK or path-heavy text.
  - **M1:** the hard cut can split a surrogate pair.
  - **M2:** no CJK sentence punctuation is recognised.

### T7: stop speech on a project change or when hidden. Partly met.

- `useEffect(() => () => hushRef.current(), [root])` (WorldAsk.tsx:184) stops speech on a root change and on unmount.
- A `visibilitychange` listener (lines 185-189) hushes when the page goes hidden.
- **Spec tension:** the verified T7 row says "Leave visibility alone, unless David wants it to stop", but the brief says hidden must stop speech. The implementer built the stop on hide. David needs to rule on it, and it belongs on the sign-off list.
- **Gap (I2):** the rule covers only the transition to hidden. An answer that lands while the app is already hidden is read aloud.

### T8: mic.cancel wiring. Met, but only latent on this branch.

- The wiring matches `useVoiceInput.ts` on 9ffe9158:
  - `cancel: () => void` at line 36 and `notice: string | null` at line 29.
  - `cancel()` bumps both the capture and transcribe generations, drops the capture, clears the notice, and leaves `error` in place.
- WorldAsk calls `mic.cancel()` (through `dropMic`):
  - on Esc;
  - on a typed submit;
  - from the answer panel's and the error panel's onClose;
  - on a root change and on unmount (line 113).
- `micBusy` counts listening and transcribing only when `cancel` exists, so Esc on a branch without voice keeps its old meaning.
- Because 9ffe9158 is not merged into t12/ui, none of this runs in the app until the merge (see M9).

## Findings

### Critical

None.

### Important

**I1. The watchdog budget counts words only, so it cuts real speech.**
- **Where:** `pieceBudget` at WorldAsk.tsx:70, `piece.split(' ').length * 800 + 5000`.
- **Trigger:** any piece with few spaces relative to its length:
  - a Chinese or Japanese answer. The probe gave a 220-character CJK piece a budget of one "word", 5.8 s, while speaking it takes about 40-60 s.
  - a sentence made mostly of file paths. The probe gave a 183-character, 10-word piece 13 s. Each `src/renderer/...` path is read out slash by slash, which takes well over 13 s.
- **Effect:**
  - The watchdog fires while the engine is still talking.
  - Because `end()` does a full `hush()`, the rest of the answer is dropped too, not just that piece.
  - It is silent: `speaking` goes false and nothing tells the person why the reading stopped.
  - Ordinary English is fine. The probe gave a 30-word, 161-character piece 29 s.
- **Fix:**
  - Base the budget on characters as well, for example `Math.max(words * 800, piece.length * 120) + 5000`.
  - Optionally, have the watchdog advance to the next piece instead of hushing everything. That needs care, because on Linux `onend` never fires, so each piece would cost its whole budget. Keeping the full hush with a generous character-based budget is the simpler option.
  - Add a test with a no-space 220-character piece that asserts it is still speaking at about 6 s.

**I2. An answer that lands while the app is hidden is read aloud.**
- **Where:** the speech effect at WorldAsk.tsx:190 (`[speak, state, answer]`) and the visibility listener at 185-189.
- **Trigger:**
  1. Ask a question.
  2. Switch to another app or minimise while it is Thinking.
  3. The answer arrives while `document.visibilityState === 'hidden'`.
- **Effect:**
  - The listener only reacts to the change to hidden, which already happened before speech existed, so the answer is spoken in full in the background.
  - That contradicts the rule this diff sets (hidden stops speech): speech that started while visible stops on hide, but speech that starts while hidden plays.
  - The same happens when the settings fetch resolves late (`speak` flips true after the answer) while the app is hidden.
- **Fix:**
  - In the speech effect, return early (no `speaking` state) when `document.visibilityState === 'hidden'`. Choose between not reading the answer at all and starting it on the next `visible`. Not reading it is simpler and matches "hidden stops speech".
  - Add a test that dispatches hidden first, then resolves the answer, and asserts `speak` was never called.
  - Put the whole hide rule on David's sign-off list, because the verified T7 row said to leave visibility alone.

**I3. Going home, or unmounting Ask, leaves the answer's tour running in the paused viewer.**
- **Where:**
  - useWorldAsk.ts: the unmount cleanup only runs `cancelCurrent` and `clearTimers`, not `stopTour` or `cancelActions`.
  - WorldView.tsx: the world-change and home effect clears the card but does not call `viewer?.cancelActions()`.
  - `askSlot` renders only when `!home`, and WorldCard renders without a `!home` guard, after WorldHome in the DOM.
- **Trigger:**
  1. Ask a question whose answer plays a tour.
  2. While a step is in its dwell (`renderCard(caption)`, `await r3.frame`, `sleep(TOUR_STEP_MS)`), go to WorldHome.
- **Effect:**
  - `clearTimers` stops the next sentence from chaining, but the step already queued keeps running.
  - The next step's `renderCard` draws a tour caption card over WorldHome. If the paused rig never resolves `frame`, the flight is left pending until the next viewer action.
  - T4's goal is that no timer or flight is left after a close, a project change or an unmount, and the unmount half of that is not met.
- **Fix:**
  - Call `stopTour()`, or `viewerRef.current?.cancelActions()`, in useWorldAsk's unmount cleanup.
  - Also call `viewer?.cancelActions()` in WorldView's home and world-change effect, so the toolbar tour is covered too.
  - Add a test: start a tour, unmount, and assert `cancelActions` ran and no card appeared.

### Minor

**M1. The hard cut can split a surrogate pair.**
- **Where:** WorldAsk.tsx:63, `word.slice(i, i + 220)`.
- **Trigger:** a single "word" longer than 220 code units that contains astral characters, such as an emoji run or certain CJK extension characters. The probe on `'a' + '😀'.repeat(150)` produced a piece with a lone surrogate.
- **Effect:** the engine reads a replacement character or skips it, and the brief asks for no split pairs.
- **Fix:** when the code unit just before the cut is a high surrogate (0xD800-0xDBFF), cut one unit earlier. Add a test.

**M2. No CJK sentence punctuation is recognised.**
- **Where:** the split regex `/(?<=[.!?]) /`.
- **Effect:** CJK text is never split at sentences, only hard-cut every 220 characters in mid-sentence. This makes I1 worse.
- **Fix:** split with `/(?<=[.!?])\s+|(?<=[。！？])/`. This is still ES2018 lookbehind.

**M3. `onMap2d` does not call `cancelBookmark()`.**
- **Where:** WorldView.tsx:585. Compare lines 559, 719 and 880-881.
- **Effect:** a bookmark restore in flight lands after the switch to 2D. Task 9 deferred this must-fix, and it sits next to T3's "2D cancels everything".
- **Fix:** add `cancelBookmark()` to `onMap2d`.

**M4. `tourCard` is duplicated in the export.**
- **Where:** `src/world-export/controls.ts:159-160`.
- **Effect:** this deviates from the verified T3 fix, which asked for one copy. The two copies will drift.
- **Fix:** EXP imports `tourCard` from engine/cards. If the export bundle cannot take that import, record why in the plan.

**M5. A toolbar tour started during an answer's chain is cut short.**
- **Trigger:** while an answer's sentence actions are chained, the person picks a tour from the toolbar.
- **Effect:** `queue.play` cancels the answer's current play, which resolves its link. `playGen` has not changed, so the chain starts the next sentence's play, and that cancels the person's tour.
- **Fix:** have `onTour` stop the answer's chain (`askStopRef` or `clearTimers`) before it plays.

**M6. The 2D tour card goes stale on a document refresh.**
- **Where:** the `onTour` 2D branch.
- **Effect:** the card holds its HTML from the old document, so after a recompile it can list captions for steps that no longer exist.
- **Fix:** close the card on a doc change, or rebuild it from the refreshed tour.

**M7. Speech can start late.**
- **Trigger:** the settings fetch resolves after the answer is shown.
- **Effect:** the answer is read aloud some time after it appeared, possibly after the person has started reading or scrolling.
- **Fix:** speak only answers that arrive after `speak` is known, or skip speech when the answer is older than a few seconds.

**M8. Two `role="status"` regions can be on screen at once, which is the implementer's concern.**
- **Where:** the Thinking pill at WorldAsk.tsx:280 and the notice line at 382. WorldView's `world-notice` at 961 is a third.
- **Judgment:** this is a real but modest a11y defect, not a blocker.
  - Several status regions are legal ARIA, and pane-wide uniqueness never held anyway, because WorldView already has its own status notice.
  - The real problems:
    - Both regions are conditionally mounted together with their text, and screen readers announce a live region unreliably when it is inserted with its content already in it.
    - When both appear in the same tick (the 5-minute cap notice, then the auto-ask's Thinking), NVDA and JAWS may read only one.
    - The notice is only cleared by the next `start()` or `cancel()`, so it stays under the answer.
- **Fix:**
  - Keep one always-mounted, visually hidden `role="status"` region in WorldAsk whose text is "Thinking…" while thinking, otherwise the notice, otherwise empty. The existing sr-only `world-ask-live` region could serve.
  - Make the visible pill and the notice line plain elements, or mark them `aria-hidden`.
  - Also clear the notice when a question is asked: dropMic on submit already calls `cancel()`, which clears it, but the auto-ask path from the voice transcript does not.
  - If the pill loses its role, update the e2e locator `[role="status"]:has-text("Thinking")` (e2e/world-ask.spec.ts:283, 344, 349) and the unit tests (WorldAsk.test.tsx:224, 584, 1298).

**M9. The T8 code is dead until the voice branch merges.**
- **Effect:** the `(mic as {cancel?: ...})` and `{notice?: ...}` casts hide whether the real hook has them. If the voice branch renames either one, nothing fails to compile.
- **Fix:** drop the casts when t18/voice lands, and keep a check that both branches are merged in the integration plan.

## Test quality

- **Strong:**
  - The watchdog boundary is tested (6599 ms still speaking, 6600 ms hushed).
  - A throw from the constructor and from `speak()` is caught.
  - A run-on sentence is split into pieces.
  - Esc is tested with speech on and off, while listening and while transcribing, and without `cancel`.
  - Each dropMic point has a test.
  - The root change, the hide and the speech-after-unmount cases are tested.
  - Sequenced plays wait for the previous play.
  - stop is tested with and without a tour, and the root change is tested mid-tour.
  - The 2D tour card is tested with and without WebGL, and the 2D switch is shown to cancel.
  - Coverage of the touched files is 100% across the world suite.
  - The implementer's claim that every new test failed before its fix holds for these, judging by what each one asserts, with one exception below.
- **Weak or missing:**
  - "Closing the answer stops its tour" would pass before T4, because dismiss already cancelled under U5. It is a regression guard, not proof of the fix.
  - There is no test for a new question asked while the old answer's chain is queued. The gen bump guards it in the code, but nothing pins it.
  - There is no test for an answer that lands while hidden (I2), a no-space or path-heavy budget (I1), a surrogate split (M1), CJK punctuation (M2), or an unmount mid-tour (I3).
  - All T8 tests use a double for `cancel` and `notice`. Nothing runs against the real `useVoiceInput` (M9).
  - E2E was not run, as the implementer reported. The Thinking locator still matches.

## Verdict

**Spec compliance:** T3, T4 and T8 are met. T6 and T7 are partly met. T8 only runs once t18/voice merges.

**Quality:** approve once I1, I2 and I3 are fixed. Each is a small, local change with one test. The Minor findings can follow, but M3 and M4 are cheap and close T3 completely.

**Counts:** 0 Critical, 3 Important, 9 Minor.

**For David's sign-off:**
- whether hiding the app stops speech (T7 tension);
- the reused export wording on the 2D tour card.
