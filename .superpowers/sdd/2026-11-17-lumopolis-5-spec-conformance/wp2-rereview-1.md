# WP2 re-review, fix round 1

- **Diff:** b1ff7cb4..bebbf809 (branch t7/wp2, 6 files, +100/-11). Read-only.
- **Proof run:** `createWorldViewer.test.ts` 113/113 and `mainIndexBranchesA.test.ts` 31/31 (run alone), env vars unset, Git on PATH. I did not re-run the implementer's fail-without-fix experiment; see "Tests" below.

## Findings

| Item | Status | Evidence |
|---|---|---|
| I1 | **Fixed** | See below. |
| M1 | **Fixed** | src/main/index.ts:953-954 adds `mainWindow.on('focus', sendShown)`. |
| M5 | **Fixed** | e2e/world-platform.spec.ts:393-394 and e2e/world-view.spec.ts:256 click close with a 5 s timeout and `.catch`. world-platform still asserts the card count is 0 afterwards. |
| M2, M3, M4 | Deferred (out of scope) | Rulings accepted. |

### I1 detail (createWorldViewer.ts)
- **select() ends the tour:** :401-404 sets `tourCard = false` then `endTour()` before `selection` is assigned. `openCard` goes through `select` (:720), so clicks, tree/chip choices and an answer's card are covered.
- **highlight/focus, flow, draftProposal:** `endTour()` at :726, :733 and :746 (draftProposal at :772 in the new file). In 2D, highlight and flow return before `endTour` (`if (!r3) return`), but nothing is lit in 2D, so no conflict. draftProposal ends the tour in 2D too.
- **endTour clears only the tour's own state:** :713-714 `if (tourCard) renderCard(null)`, `if (tourLit) setFocus(null)`. The flags are reset by every `renderCard` (:223) and `setFocus` (:374) call, and set again only after the tour draws its caption (:756) and focus (:760).
- **Host and viewer agree on the selection.** The tour clears `selection` and emits once when it draws a caption (:754). `select()` then sets the selection and emits once (:408). The tour's own end no longer touches the selection or emits, so there is no stray `select(null)` and no missing event.
- **Flag orders checked:**
  - Tour sets a card, then the user re-selects the same node: `tourCard` is reset first, so endTour skips the card, and the select card replaces the caption with no null in between.
  - Tour moves to the next stop: `renderCard` resets `tourCard` and the step sets it again. `setFocus` resets `tourLit` and the step sets it again.
  - Esc: `cancelActions` calls `endTour`, which clears the card and highlight while the flags are set.
  - New tour during a running one: `endTour()` at :746 clears the old caption and highlight, then the new step sets its own. This is synchronous, so the host sees null then caption in one tick. It is the same as before the fix.
  - Tour whose stops are all gone: no caption, `tourCard` is false, so nothing is cleared (test expectation `[]`).
  - A user choice made while the tour highlight is on: `select` calls `endTour`, which runs `setFocus(null)` because `tourLit` is still true, then `select` sets its own focus in the same tick. No visible flicker.
- **No timers or flights left behind.** `endTour` does `tourToken++`, `wakeDwells()` (clears timers and resolves the sleep) and `r3.stopFlight()`. The tour loop checks `mine !== tourToken` after each await and returns. The new tests assert `vi.getTimerCount() === 0` and `r.stopFlight` called.

## M1 spam and double-fire
`focus` and `show` can both fire, but each sends only a boolean. WorldView.tsx:158 uses `setShown`, which React bails out of on equal state, and threeRenderer.ts:2823 `setPaused` returns early on an unchanged value. So there is no renderer work and no double unpause. A focus on a minimised window sends false and does not wrongly unpause.

## Tests
- **New tests:** 3 in createWorldViewer.test.ts (2D click during the last stop, 3D answer card and highlight, flow and draftProposal), plus the main test extended with a minimise then focus case (`[false,false,true,true,false,true]`).
- **Would fail without the fix:** the implementer reports 4 failures against the old file, 3 of them 30 s timeouts. Reading the tests agrees. Without `endTour` in `select`, `apply` and the dwell never settle (`await done`), and the cards, `select(null)` and timer assertions would break. I did not repeat the experiment, since it needs editing the file.
- **Gaps (not blocking):** no test for the "re-select the same node while the tour caption shows" order. Flag logic covers it by reading.

## ES2020
No `.at(`, `findLast`, `replaceAll`, `??=`, `||=`, `&&=` or `hasOwn` in the added lines.

## New Critical or Important issues
None.

## Out of scope (untouched code)
- A `reset` action or a `deselect()` during a tour clears the caption (and resets the flags) but leaves `tourActive` true, so the next tour step draws its caption again. This is the same as before the fix. Low impact; note only.

## Verdict
**Approve.** I1 fixed, M1 fixed, M5 fixed. Counts: Critical 0, Important 0, Minor 0 new (M2-M4 deferred).
