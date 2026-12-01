
## Codex re-review (david-linux, 4ed09c44, full range from v1.63.2 f45dbb48): LAND AFTER FIXES
- HIGH stuckProcesses.ts:849: the CLM branch emits JSON in the console code page but Node decodes UTF-8; on a DBCS code page (CP932) a trail byte 0x5C becomes a backslash, so one process name or command line makes the whole JSON invalid and the scan returns zero rows.
- MED stuckProcesses.ts:914: the fallback opens handles to any git-* process, but the UI only shows GIT_NAMES; unrelated same-session git-* processes get StartTime/TotalProcessorTime opens for nothing.
- MED stuckProcessesLockdownProof.test.ts:33: registry delete errors are swallowed and every cleanup runs inside vitest; a killed worker leaves the policy set for the runner VM; test.yml:161 has no independent cleanup step.
- MED stuckProcessIpc.ts:72: a closed window's waiter stays in `waiters`, so a shared scan keeps PowerShell running until the timeout after the other window cancels.
- LOW stuckProcesses.ts:723/:897: the 4000 cut counts UTF-16 units and can split a surrogate pair.
- LOW stuckProcesses.ts:695: /Date(ms+0530)/ falls through to Date.parse and becomes 0.

## Codex R3 delta review (4ed09c44..3f22ae9f): LAND AFTER FIXES
- HIGH stuckProcesses.ts:1235: an incomplete CLM list (dropped rows, or a timeout after some rows with zero dropped and no warning) still drives orphan detection and kill revalidation; a live parent's row dropped in both scans makes its Git child "orphaned" and Kill all stuck terminates it.
- MED :921: CreationDate bypasses ASCII sanitising; the wrapped DateTime shape can carry a localized DateTime string (CP932 0x5C again). DateTime-only object still parses to 0 (the test expects it).
- MED :895: `-replace` is case-insensitive; letters that case-fold to ASCII (Turkish İ) survive the negated range. Use `-creplace`. chcp 932 doesn't change culture.
- MED :686: the surrogate-safe cut at 3999 units bypasses the display logic that detects truncation at 4000 (the shell harness shows instead of the command); tests check the cut, not the display.
- MED test.yml:169: cleanup treats every reg query failure as absence; access denied on both delete and query passes. Same at stuckProcessesLockdownProof.test.ts:52.
- LOW lockdownProofGate.ts:24: the skip matches the display name only; another workflow named Unit run, a non-dispatch event, or a mistyped opt-in all skip.
- LOW ProcessesSettings.tsx:424: in-app help still promises a basic list when WMI times out; under CLM the scan fails instead.
- Fine: GIT_NAMES filter shared, waiter removal and abort, no replacement-run clobber, -replace allowed in CLM, CR/LF can't split rows.
