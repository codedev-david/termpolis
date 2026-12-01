# FLAKES fix round 7 brief (2026-11-30)

The reviews of batch/flakes 61a0d9c4 are Codex R6 (flakes-codex-review.md) and Opus R6 (flakes-review.md). Both say LAND AFTER FIXES. The base is 61a0d9c4. Your R6 mutant and coverage runs (46337324517, 46337330920) still count for the lines this round does not touch, so finish them.

## BLOCKING (red test first, then the fix, then green on Actions)
- **FR6-1 (Codex MED WorldView.tsx:587; Opus N1 is related):**
  - A pane that adopted another run's first map must lose it only when THAT run fails. Its own run's failure does not count; nor does any other run's.
  - Probe: run A publishes its first map, then the pane's run B fails during its snapshot while A is still active. Today B's failure clears A's map, through both the update handler and the compile response.
  - The pane also remembers which run an adopted first map came from (Opus N1). That run's full world then replaces the first map, and that run's failure clears it, even when the map arrived before the pane started its own compile.
- **FR6-2 (Codex MED WorldView.tsx:688):** a late foreign fetch must never replace a world that is newer or fuller.
  - Probe:
    1. Delay the fetch for A's provisional update.
    2. Start a second local compile.
    3. Resolve the initial compile with a full world.
    4. Release A's fetch. Today the provisional map replaces the full world.
  - The fix: once a full world is shown, no provisional first map replaces it.
- **FR6-3 (Opus N2):** the cleanup at :606 also resets the record of which run is shown on the bar. Pin it with a test.
- **FR6-4 (Opus I1):** add a "Round 6/7" section to flakes-report.md. It records:
  - the red-then-green test names;
  - the mutant, coverage, soak and full-suite run ids (46329841394, plus the new ones);
  - the worldCompileCancel follow-up.

## ACCEPTED AS DOCUMENTED DEVIATIONS (no code; write each in flakes-report.md and inputOrigin.ts's header comment)
- **Codex MED inputOrigin.ts:118 (byte collision):**
  - A program reply is tagged as typing only if its bytes exactly equal the text the person's IME just added to the textarea.
  - The probe has to put ESC sequences into the textarea, which an IME cannot produce. The cost of a match is one false typing signal, which only defers the world compile.
  - Add one test that pins the real case: a 229 key that adds normal text, followed by a CPR, leaves the CPR untagged.
- **Codex MED inputOrigin.ts:101 and Opus N4 (two fast-typing races):** each race loses one keystroke's typing signal while the person is typing anyway, so the backoff still holds from the surrounding keys. Document both.
- **Opus N3 (compositionend never fires):** this is a browser bug. Document it in post-2.0-followups.md.

## Finish
- Mutants on the new guards, with an equivalence argument for each survivor.
- 100% changed-line coverage.
- Soaks on 3 OSes at the final head.
- The whole suite with os=all, and task=static.
- Push batch/flakes, fast-forward only.
- Report in under 300 words.
- Use run-status.json only: no `gh run watch` and no API polling.
