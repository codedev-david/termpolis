# UI tours/speech follow-up (t12/ui, base 6e89c531 F-R3, head 44fbfbbd). The controller recorded this from the implementer's return, because the harness refused the subagent's report write.
Commits: 61d5d657 T3 (cancelActions on the 2D switch; a 2D tour card shows its title and captions) · 64457c9c T4 (stop() covers reveal timers + flight; each sentence's actions wait for the previous play; Esc counts playing) · 3a96de4d T6 (speech in pieces of at most 220 chars, try/catch, per-piece watchdog of words×800ms+5s) · d49db867 T7 (speech stops on a project change or when the app is hidden; the reading is invalidated first) · 2b2be084 T8 (mic.cancel?.() on Esc, a typed question, close, a project change, unmount) · 44fbfbbd voice notice line (read through an optional cast).
Tests: every new test failed before its fix. World renderer 1174 pass with 100% on WorldView/WorldAsk/useWorldAsk/cards; full renderer 5143 pass; tsc clean; eslint 0 errors. e2e world-view/world-ask NOT run (lock contention).
Rulings by the implementer: tourCard is copied verbatim into engine/cards.ts (controls.ts keeps its copy); speech does not resume when the app is shown again; Esc counts playing; text pace runs ahead of the queued flights; 220-char pieces.
Concerns: two role=status regions can show at once (the 5-min notice plus Thinking), which breaks the U10 rule that the status stays unique · the export's setFlat has the same T3 bug (→ EXP) · it relies on WP2 making viewer.play bump tourToken · T11 push-to-talk in Ask deferred · the implementer checked cancel on 85d95ec2 only; t18/voice 9ffe9158 HAS cancel (useVoiceInput.ts:36), so the optional cast becomes a plain call after voice lands.

## Fix round 1

Fresh implementer (the original could not be resumed). Worktree `repos/termpolis-ui`, branch t12/ui, head checked at 44fbfbbd before starting; head after this round 40413626. Each finding is its own commit (`git commit -F`, LF, "lumopolis: " prefix, Co-Authored-By trailer). Every new test was run against the pre-fix file (restored from `git show HEAD:<file>`, no stash) and failed there, except the ordinary-English budget test, which is a guard and passes both ways.

**Commits**
- ebf48f49 I1: `pieceBudget` = max(words x 800 ms, characters) + 5 s. Characters count 500 ms for a CJK/kana/Hangul one (incl. full-width punctuation and astral CJK), 400 ms for a symbol (slash, dot, underscore: read out as words), 120 ms for a letter, digit or space. The 5 s engine start stays the floor. A 220-char CJK piece: 5.8 s -> 115 s; the probe's path piece (156 chars, 5 words): 9 s -> 29.3 s; 30-word English: 29 s, unchanged (words win). On Linux, where `onend` never fires, the budget is how long `speaking` holds a newer world off; 115 s is the worst case (a 220-char CJK piece).
- e474d9fb I2: the speech effect returns before speaking when `document.visibilityState === 'hidden'`; the answer is marked as handled first, so coming back does not read it late. This also covers the `speak` setting resolving late while hidden. The stop on hide is unchanged.
- da751d9b I3: useWorldAsk's unmount cleanup is `stopTour` (it replaces the bare `clearTimers` cleanup, which cleared `playingRef` first and so would have hidden the tour from a later stopTour). stopTour calls `cancelActions` when the answer's tour plays and leaves a tour the person started alone, matching the existing "stop with no answer tour running leaves the viewer alone" rule. WorldView's world/home effect calls `viewerRef.current?.cancelActions()` when a world was drawn (`docRef.current !== null`; nothing can play before), through a new `viewerRef` so the effect's deps (and the exhaustive-deps lint) stay as they were.
- 2a9ab5cb M1: the hard cut moves back one code unit when it would end on a high surrogate.
- 285c0487 M2: the sentence split is `/(?<=[.!?]) |(?<=[。！？])/` (ES2018 lookbehind).
- 40413626 M3: `onMap2d` calls `cancelBookmark()`.

**Minors**
- M1 fixed (2a9ab5cb): cheap, inside WorldAsk.tsx.
- M2 fixed (285c0487): cheap, inside WorldAsk.tsx; it also shortens CJK pieces, which helps I1.
- M3 fixed (40413626): one call in WorldView.tsx.
- M4 left: the fix is in `src/world-export/controls.ts` (outside the files this round touches) and needs a check that the export bundle can import engine/cards; belongs to EXP.
- M5 left: stopping the answer's chain from the toolbar's `onTour` needs a new `WorldAskLink` member registered by WorldAsk, plus a ruling on whether picking a tour also reveals the rest of the answer (what `stop()` does). Not a one-liner.
- M6 left: rebuilding or closing the 2D tour card on a doc refresh needs WorldView to remember which tour the card shows; small but new state, and it wants a ruling (close or rebuild).
- M7 left: when to skip a late reading (a time threshold, or only answers after `speak` is known) is a product ruling. Note: I2 already stops a late reading while the app is hidden.
- M8 left: one always-mounted status region means changing the Thinking pill's role, the e2e locators (e2e/world-ask.spec.ts:283, 344, 349) and the unit tests; not cheap and e2e was not run this round.
- M9 left: cannot be fixed until t18/voice merges; drop the optional casts then.

**Covering tests added**
- tests/renderer/world/WorldAsk.test.tsx (T6): "a 220-character CJK piece, with no spaces, gets 500 ms a character, not the one word its spaces count"; "a piece made mostly of file paths gets 400 ms for each slash and dot, which are read out as words"; "ordinary English keeps its word budget, the larger of the two"; "CJK text is broken after its own sentence marks, not cut mid-sentence"; "a word cut into pieces is never cut between the two halves of an emoji".
- tests/renderer/world/WorldAsk.test.tsx (T7): "an answer that lands while the app is hidden is shown but not read, and coming back does not read it late".
- tests/renderer/world/useWorldAsk.test.ts (T4): "unmounting mid-tour (the home) stops the tour in the viewer, and nothing queued plays later; with no tour it leaves the viewer alone".
- tests/renderer/world/WorldView.test.tsx: "another world or the home stops what the viewer is playing, so a tour cannot caption over the home (T4)" (with and without WebGL); the bookmark-flight test now also cuts the flight with the 2D map switch.

**Commands and output** (Git Bash, from the worktree root)

```
unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER && export PATH="/c/Program Files/Git/cmd:$PATH" && npx vitest run tests/renderer/world/WorldAsk.test.tsx tests/renderer/world/useWorldAsk.test.ts tests/renderer/world/WorldView.test.tsx tests/renderer/world/WorldViewAsk.test.tsx tests/renderer/world/WorldViewSources.test.tsx --coverage --coverage.include=src/renderer/src/components/World/WorldAsk.tsx --coverage.include=src/renderer/src/components/World/useWorldAsk.ts --coverage.include=src/renderer/src/components/World/WorldView.tsx

 Test Files  5 passed (5)
      Tests  329 passed (329)
Statements   : 100% ( 1157/1157 )
Branches     : 100% ( 686/686 )
Functions    : 100% ( 247/247 )
Lines        : 100% ( 853/853 )
```

```
npx tsc --noEmit -p tsconfig.web.json --composite false     -> no output, exit 0
npx eslint <the three source files and three test files>     -> no output
ES2020 scan of the added lines (.at(, findLast, replaceAll, Segmenter, structuredClone, logical assignment) -> none
CR count in the diff and the commit messages                  -> 0
```

Not run: the full suite, tsconfig.node.json (no main-process file changed), e2e.

**Concerns**
- The hide rule (T7, now including I2) still needs David's sign-off: the verified T7 row said to leave visibility alone.
- The character weights are estimates (about twice a slow pace), not measured against a real engine; the worst-case hold on Linux is 115 s for a 220-char CJK piece.
