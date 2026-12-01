# PRC2 round 4a fix brief (lead ruling, 2026-11-30)

Reviews of 1068988d..abdfa6e0:
- Codex R4a (prc2-codex-review.md): LAND AFTER FIXES, 3 MED, 1 LOW.
- Opus R4a (prc2-review.md): LAND AFTER FIXES, 0 BLOCKING, 2 IMPORTANT, 2 NIT.

Both find that P4-1 and P4-2 are not yet satisfied. Check every claim yourself, write a red test or mutant first, and give the run ids. Send the cause report before the head's runs. 4b still waits until 4a lands.

## Must fix
- **F4a-1: a declarator in brackets (both reviews).**
  - The declaration look-back at winjobStatic.test.ts:424-428 skips `*` but not `(`. Make it skip `(` too.
  - Two mutants must now fail the gate: `DWORD pid, (JobObjectExtendedLimitInformation) = 9;` and `DWORD *(JobObjectExtendedLimitInformation) = (DWORD*)9;`.
  - Show that calls, `if (`, `sizeof(` and casts still don't count as declarations: a pin case for each.
- **F4a-2: mutant 8 is not equivalent (both reviews).**
  - After `close`, `assign(job, 0)` and `assign(job, -0)` must answer 87 (winJob.process.test.ts:389). That kills mutant 8 on any build: rerun it and give the run id.
  - Correct both comments (winJob.process.test.ts:394-397, winjobStatic.test.ts:764-767). Removing the range check changes the answer. An out-of-range double-to-DWORD cast is undefined behaviour in C, so the range check must come before the cast. The 2**32+pid wrap is MSVC x64 behaviour, not C's.
  - Confirm in winjob.c that no cast happens before the range check, with file:line.
- **F4a-3: the skips that could hide a test on Windows CI.**
  - 8.3 test (winJob.test.ts:355):
    - On Windows under GitHub Actions it FAILS when no short name is available; the runners always have one.
    - Elsewhere it skips only when no path component really expands from its short spelling, and it logs the reason. A plain realpath difference (case, junction) doesn't count.
  - Case-variant junction (:414-421): quote the "ran on win32" log line from a run in the report. On Windows under GitHub Actions, if fsutil can't make a case-sensitive directory, the test fails rather than skips.
- **F4a-4: extra direct `js_*` calls (Codex MED; Opus NIT).** Each `js_*` occurrence must be its definition or its exact descriptor slot. Add a mutant that adds a direct call.

## Then
- Mutants: the new ones above, plus the 18 from R4a still killed, 0 invalid. C mutants 7, 8 and 9 on Windows; any survivor needs an equivalence argument that both reviewers would accept.
- Changed-line coverage 100% at the final sha. Static. winJob and worldAcceptance on 3 OSes. Full Windows coverage.
- CI-1 draft PR to main, closed after its run.
- A report under 300 words, then I run the delta reviews again.
