# PRC2 round 1 fix brief (lead ruling, 2026-11-29)

Reviews of 69c2b456..e50bf766: prc2-codex-review.md (Codex R1) and prc2-review.md (Opus R1). Both say LAND AFTER FIXES.
Fix everything below on batch/prc2 before anything wires it in. Write a red test first for each behaviour, with run ids. Round 2
(wiring) starts only after this lands.

## Must fix
- **P1, exact-file load** (Codex HIGH). Don't let `createRequire()` resolve the addon:
  - Check the exact path is a regular file, not a symlink or a directory.
  - Check its canonical path (`fs.realpathSync.native`) is the expected one.
  - Then load that exact file with `process.dlopen` (a `{exports:{}}` module), with no extension or directory fallback.
  - Tests:
    - a planted `termpolis_winjob.node.js`, or a `termpolis_winjob.node/index.js` directory, next to a missing binary
      never runs (a sentinel side effect stays unset) and the result is null;
    - a symlink to elsewhere is refused.
  - Fix the comment that overclaims: a per-user install's resources folder is user-writable. Say what the check does
    protect against.
- **P2, a static EDR check that can't be dodged** (Opus IMPORTANT 1, Codex MED).
  - Scan every C/H source under native/winjob, recursively, including what binding.gyp lists.
  - Allow only a fixed list of Win32 calls. Ban GetProcAddress, LoadLibrary*, GetModuleHandle*, `##` token pasting, and
    function-pointer aliases of Win32 calls.
  - Assert that every `QueryInformationJobObject` and `SetInformationJobObject` information-class argument is a named
    allowed constant, never a number or a cast.
  - On Windows CI, also pin the built `.node`'s import table to the exact expected kernel32 list (dumpbin, or a small PE
    reader in the test).
  - Mutants: each evasion the Opus review lists (class 3 by number, a split string, `##`, a function-pointer alias)
    must turn the test red.
- **P3, the native tests can't skip on Windows CI** (Codex MED). They must fail when the addon is missing whenever
  `GITHUB_ACTIONS === 'true'` on win32, whatever `CI` is set to. Unit-test the gate.
- **P4, one deadline from terminate()** (Codex MED) for every observation: the deaths, the pipe close and activeCount.
- **P5, assign(job, NaN)** (Codex MED): reject NaN, infinities and non-integers before the DWORD cast, returning
  ERROR_INVALID_PARAMETER. A raw-addon test passes NaN, -1, 2^32 and 1.5.
- **P6, mutants are honest** (Opus IMPORTANT 2):
  - A failed default load is cached, so it isn't retried as a main-thread require on every call. Add a test that
    counts load attempts across calls.
  - The cache test asserts a non-null first result from a working fixture and exactly one load attempt (Codex LOW).
  - Drop any equivalence claim that isn't real. The "null without the addon" survivor must be killed on the OS where
    it's live, or argued per OS.

## Also fix (NITs)
- A throw inside the addon returns its own error code, not 87, which reads as "no such pid".
- TerminateJobObject uses a distinct exit code that means "cancelled by Termpolis", named in winJob.ts.
- The member-count check survives runner-image changes: assert the members you started are in the job and gone after
  terminate, not that there are exactly 6.
- The pid-reuse assumption in the test is stated in a comment, with the guard you rely on.

## For round 2 (recorded, not this round)
- Hold the job strongly until dispose.
- Assign only in the spawn turn.
- The prompt gate is the only fix for the spawn-to-assign race (worldClaudeExec has no gate).
- In a utility process, pass isPackaged and devRoot explicitly.
- Sign the `.node`: David's call.

## Then
Mutants (an equivalence argument per survivor, per OS); changed-line coverage of 100% on Windows; static; a CI-1 draft
PR at the new head, closed after its run. Report in under 300 words.
