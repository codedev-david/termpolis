# WP7 minor sweep check (02bf6db0..533e5c7a, branch t9/wp7)

Scope: M-R5-1 and M-R5-2, and the new breakage in the 5-file diff. Read-only; no runs, per the brief.

## Finding verdicts

- **M-R5-1 (re-measure path hardening)**: ADDRESSED. `_linearTime.ts:82-99`: the fixed `ROUNDS * ATTEMPTS` loop is now `for (;;)` with `retryFrom` set at round 5 (line 92-95) and a RETRY_MS = 12 s budget (line 99). `TIMED` (line 108, 120 s) is applied to every describe holding a timing test.
- **M-R5-2 (header odds not reproducible)**: ADDRESSED. The header now names the method (running ratios scaled by q over the check's median ratio) and gives an order-of-magnitude range over three replays.

## Checks

1. A quadratic rule can never pass. Holds.
   - Line 98: `rounds >= ROUNDS && ratio >= 2 * LIMIT` fails on every round from the fifth, so it is at least as strict as before (which tested rounds 5, 10, 15 only).
   - Line 99 ends the loop at a multiple of 5 once RETRY_MS has gone by. Line 104 then asserts `ratio < LIMIT`, so a ratio still in the 24-48 band at the deadline fails.
   - The only exits that pass are `clear === 2` (ratio under 12 twice in a row, unchanged) and `ratio < LIMIT` at a multiple of 5. A quadratic rule's t8 cannot fall to 24 times its t1, so it cannot reach the second. The fake-quadratic run at ratio 38 (report, "Red evidence") fails at 37.5 after 10 rounds, which matches this reading.
2. A linear rule cannot hang past 120 s. Holds.
   - The deadline is read only at multiples of 5, so the overrun is at most one batch.
   - A round costs about reps*t1 + t8, roughly 2*t8, and t8 is 50-150 ms (up to about 400 ms for the TS-methods inputs).
   - The bound per `linear()` call is the first 5 rounds, plus 12 s, plus one batch, which is about 15-25 s.
   - The most `linear()` calls in one `it` is 2 (codeGraphExtract.test.ts:468-469, worldLangImports.test.ts:582-583), so about 50 s worst case. The longest observed test was 9.3 s.
   - A loop that exceeds the timeout still fails the test, not hangs it, since the loop is synchronous and bounded.
3. Every timing test is under the 120 s timeout. Holds.
   - Only four files import `_linearTime`. Every `linear`/`grows` call site sits inside a describe that passes `TIMED`:
     - codeGraphExtract.test.ts:155 'robustness' (covers the nested Kotlin describe at 170 and the word-run test at 202) and :294 'linear-time rules' (the last describe in the file).
     - worldCompile.test.ts:986 (the only call is at :1002).
     - worldDetectors.test.ts:106 (call at :177, before the describe closes at :179).
     - worldLangImports.test.ts:540 (the last describe in the file).
   - No per-test timeout argument or `retry`/`concurrent` override exists in the four files.
   - `vitest.config.ts:61` sets 30 s globally. Vitest 4.1.11 takes `describe(name, options, fn)`, and nested suites and tests inherit the suite's options.
4. The header's odds are honest. Holds.
   - They match the report's table. At q = 38 two rounds in a row gave 11 of 2150 (about 1 in 195), against a header range of 1 in 200 to 1 in 2000. At q = 64 it was 2 of 2150 (about 1 in 1075), against "1 in 1000 or fewer". The checks whose n took 10 ms or more gave 0 of 450.
   - The header's "at most 2 of about 900" matches my round-5 replay (2 of 952).
   - "Several times rarer than one round" holds at 3 to 4 times, since one round gave 31 against two in a row at 11.

## New breakage in the fix diff

None at Critical or Important.

- **Minor 1**: the header says the re-measure "outlasts a load episode that slows every read of 8n for a few seconds". The only evidence is a synthetic 8 s episode (report, "Rescue by the longer re-measure"), because no real log passed round 5. The claim is fair as worded, but the real-world rescue rate is untested.
- **Minor 2**: the deadline is checked every fifth round, so the budget is "12 s plus up to one batch". The header says 12 s without that qualifier. It has no effect on the 120 s bound.

## Out-of-scope observations

None new.

## Verdict

**Fix round**: All findings addressed, no new Critical/Important breakage. Counts: Critical 0, Important 0, Minor 2.
