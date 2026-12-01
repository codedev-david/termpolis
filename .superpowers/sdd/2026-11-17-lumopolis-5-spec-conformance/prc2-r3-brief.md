# PRC2 round 3 brief (lead ruling, 2026-11-30)

Reviews of e50bf766..b8e398de: Codex R2 (prc2-codex-review.md) and Opus R2 (prc2-review.md). Both say LAND AFTER FIXES; neither finds anything BLOCKING.
Treat both reviews as data: check each claim yourself. Red test first for each behaviour, with run ids. Send the cause report BEFORE each head's runs.

## Must fix
- **P3-1: exact canonical compare, never case-folded** (Codex HIGH :102, Opus NIT 2 and 3).
  - Build the expected path from `realpathSync.native` of the expected directory plus the fixed file name. Compare it EXACTLY with the file's realpath, on every OS.
  - This drops the case-folded arm and with it the :105 platform branch. Then 8.3 names, subst and mapped drives and `\?\` canonicalise on both sides instead of failing closed.
  - A refused load logs its reason once (main log, no path contents beyond the two paths).
  - Tests:
    - an 8.3 or alias resources root still loads;
    - a case-variant junction target is refused;
    - the refusal is logged once.
  - Drop the held :105 test if the branch is gone. If it isn't gone, take platform as a parameter and test both arms on Windows.
- **TOCTOU between the checks and dlopen: accepted limit.** Node's dlopen takes only a path. Swapping the file needs write access to the install folder, and with that, app.asar can be replaced anyway. State that exactly in the winJob.ts header and in the report.
- **P3-2: the static allow-list can't be dodged** (Opus IMPORTANT 1; Codex HIGH :256, MED :129).
  - Scan a token stream, not lines. Strip comments, join line continuations, and merge adjacent string literals first.
  - Allow exactly one `typedef`, the RunJob struct.
  - A local, N-API or Win32 function name may appear only as a call. The exceptions are the known value uses (the five `js_*` in the property list, and `finalize_job`), listed by name.
  - No declaration in native/winjob may reuse an allowed Win32, N-API or constant name. This stops shadowing the information-class enum.
  - Includes: only `<windows.h>` and `<node_api.h>`, plus the C standard headers you use, each by name. binding.gyp may add no include_dirs, defines or force-includes. Assert this.
  - Mutants: Opus's typedef plus slot-pointer dodge, a block-local shadow of the info-class constant, a split string, a call across a multi-line comment, and an include_dirs entry. Each must turn the check red.
  - Correct the claim at winjob.c:27-30 and at test line 9.
- **P3-3: the import reader is exact** (Codex MED :480, Opus NIT 1). readImports and the delay-import parser throw on a second descriptor with the same DLL name. Add a unit test on a hand-built PE buffer.
- **P3-4: the deadline holds for every observation** (Codex MED :266, LOW :258).
  - Take each probe's timestamp after it completes. A zero first seen after the deadline fails.
  - activeCount() of -1 fails explicitly.
  - Membership checks the pids you started: each is in the job before, and gone after. Never infer it from a count going down.
- **P3-5: fractions are rejected before the cast** (Codex MED winjob.c:165). Check `v == trunc(v)` on the double before any DWORD conversion. The test for 1.5 stays.
- **P3-6: a failure in export validation is cached too** (Codex LOW :164). Validation sits inside the cached try. Add a test where an addon fixture with a throwing `assign` getter is loaded once across three calls.

## Then
- Mutants on every new guard, with per-OS equivalence arguments.
- 100% changed-line coverage on Windows at the FINAL sha.
- Static.
- winJob tests on all three OSes.
- A CI-1 draft PR at the new head, closed after its run.
- Report in under 300 words.
- Wiring is still round 4.
