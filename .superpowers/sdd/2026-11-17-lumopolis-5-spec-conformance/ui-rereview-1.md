# UI tours/speech fix round 1: scoped re-review

Diff 44fbfbbd..40413626 on t12/ui (read-only). Scope: I1, I2, I3, M1, M2, M3 and regressions.

## Ran
- Five covering test files (WorldAsk, useWorldAsk, WorldView, WorldViewAsk, WorldViewSources) with scoped coverage on WorldAsk.tsx, useWorldAsk.ts, WorldView.tsx: 329 pass; 100/100/100/100 (1157/686/247/853).
- A node probe of the new `speechPieces` (copied logic) on emoji, CJK and CJK-sentence input.
- ES2020 scan of added code: no `.at`, `Intl.Segmenter`, `replaceAll`, `findLast`. Lookbehind is ES2018; `\p{L}` with `/u` is ES2018.

## Verification
- **I1 fixed.** `pieceBudget` is max(words x 800, per-character estimate) + 5 s. A 220-char CJK piece is now 115 s (was 5.8 s). English is unchanged (words win). The guard test passes both ways, as the report says.
- **I2 fixed.** The effect marks the answer handled, then returns when hidden. It is shown, not read, and coming back does not read it late. This covers a late `speak` too. Still needs David's sign-off (verified T7 row said leave visibility alone).
- **I3 fixed.**
  - Unmount now runs `stopTour`. It cancels the viewer only when `playingRef` is true, which is only the answer's tour. A tour the person started alone is untouched (test "with no tour it leaves the viewer alone"). `stopTour` is stable. The old `clearTimers` cleanup is replaced, so there is no double run.
  - WorldView's world/home effect calls `viewerRef.current?.cancelActions()` when a doc was drawn. Deps are unchanged. `cancelActions` is safe on a disposed viewer (`r3?.stopPulses()`), so teardown order does not matter.
  - The answer's tour therefore stops on home (WorldAsk unmounts since `askSlot` renders only when `!home`) and on unmount.
- **M1 fixed.** The cut moves back one code unit when it would end on a high surrogate. Probe: `'a'+'😀'x150` -> 219,82; `'😀'x300` -> 220,220,160. Zero lone surrogates. No Segmenter.
- **M2 fixed.** `/(?<=[.!?]) |(?<=[。！？])/` splits CJK at sentence marks (probe: 100 x "你好。" -> 219,179). `add` joins pieces with a space, which is harmless.
- **M3 fixed.** `cancelBookmark()` is called in `onMap2d`.

## The implementer's concern: the 115 s hold on Linux
What `speaking` does: it feeds `busy` -> `link.setBusy`. WorldView's only use of `askBusyRef` is the push handler (line ~413): while busy, a pushed newer world is parked in `heldDocRef` and applied when busy clears.

Can it block or delay anything the user sees?
- **Cancel, a new question, a suggestion, Esc, closing the answer, the mic transcript:** not blocked. Every one calls `hush()` first (WorldAsk lines ~306, 320, 335, `submit`, `onEscape`, `onTranscript`), which clears `speaking` and releases the held world. The input is not disabled by `busy`.
- **The next answer:** not delayed. A new answer starts a new reading (`++speechGen`), and asking hushes first.
- **A project change:** hushes via the `[root]` cleanup.
- **A newer world of the same project (a push, such as a recompile or repo update) while the answer is being read:** delayed until the reading ends or the watchdog fires. This is the only effect.

When: speech on, the engine never fires `end` (Linux Chromium), and the first piece is long CJK. Then the world on screen is stale for up to 115 s. Plain English is capped at about 30 s, and mixed or path-heavy text lies between. Since the watchdog hushes the whole reading, the hold is one piece's budget, not a sum over pieces. Where `end` fires, the hold is the real reading time, which is by design.

Severity: Minor (low). Nothing is blocked or lost, the world catches up by itself, and a user action releases it at once. It is a stale picture, not a stuck UI.

Cheapest correct fix, if wanted:
1. Remove `speaking` from `busy` (`busy = state === 'thinking' || playing`). Audio does not need the map held, and the tour/flight is already covered by `playing`. It is one line plus the tests that assert the hold on speaking. It does reverse an earlier U-rule, so it needs David's ruling.
2. Alternative that keeps the rule: cap how long `speaking` holds a world, for example by clearing `busy` after min(budget, 30 s), without stopping speech. This is more code.

Recommendation: accept as is, or take option 1 with a ruling. It does not block approval.

## Findings
- Critical: none.
- Important: none.
- Minor: 1.
  - **N1 (Minor, open decision):** `speaking` can hold a pushed world for up to 115 s on Linux CJK (above). Fix as above or accept.
- Nit: the 115 s worst case is an estimate (about 2x a slow pace), never measured against a real engine; the implementer's own caveat stands.

## Out of scope (untouched code, not blocking)
- On Linux, where `onend` never fires, the first piece's watchdog calls `end()`, which hushes the whole reading. A multi-piece answer is therefore read only up to its first piece, then dropped. This is the T6 design from round 0 (the review had offered the same "full hush" as simpler). Product call: advance to the next piece on a watchdog, at the cost of the per-piece budget for each piece.
- `stopTour` casts `viewerRef.current as WorldViewer` while `playingRef` is true. It cannot be null with `playing` true, because the viewer-change effect clears `playing` first, but the unmount path has no test for a null viewer. Low risk.
- M4-M9 stay open as the implementer ruled (M4 and M9 need other branches; M5, M6, M7, M8 need rulings). e2e was not run.

## Verdict: APPROVE
Counts: 0 Critical, 0 Important, 1 Minor (N1, optional), 0 fixes required.
