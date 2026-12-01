# Hotfix 1.63.3 fix round 1 (2026-11-30)

Reviews of release/1.63.x 5d138591:
- Codex R1: hotfix-1633-codex-review.md, verdict HOLD.
- Opus R1: hotfix-1633-review.md, verdict SHIP AFTER FIXES.

Both files are in .superpowers/sdd/2026-11-17-lumopolis-5-spec-conformance/. The lead has cancelled your queued runs at 5d138591 and 67cf349c (suite, coverage, static, mutants), because this round changes the script.

## BLOCKING (red test first, then fix, then green on Actions)
- **HF-1 (Opus I-1): Constrained Language Mode.** On a WDAC/AppLocker PC, PowerShell runs in ConstrainedLanguage. There the new script's Stopwatch, `[powershell]::Create`, `WaitOne`, `[Math]::Max`, `[Console]::Out.Write` and `[Environment]::Exit` are blocked or throw, so every scan fails. v1.63.2's script worked there.
  - Fix: the script checks `$ExecutionContext.SessionState.LanguageMode` first. In anything but FullLanguage, it runs exactly v1.63.2's single pass (Get-Process suspended flags plus Get-CimInstance), with no runspace and no fallback, and the 300 s backstop still applies.
  - Tests:
    - a unit test on the script text, showing that the guard comes before any .NET type use and that the CLM branch is v1.63.2's pass;
    - a real-Windows test on GitHub's runner that starts powershell.exe with `$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'` set ahead of the script (or `__PSLockdownPolicy`, whichever works on a runner without admin) and shows the scan parses to a full list.

    If no CLM can be produced on the runner, say why, and pin it with the text test only.
- **HF-2 (Opus I-2): the EDR line.** The Get-Process loop must not open other processes on the normal path.
  - Reading `StartTime` or `TotalProcessorTime` opens a handle to every process, lsass and services included. On this employer's endpoint that is the credential-dumping signature that already raised alert RQ-SH-002897-07. v1.63.2 read only Id and Threads, which come from the snapshot and need no handle.
  - Fix:
    - The normal path reads only what v1.63.2 read.
    - The basic list's extra fields (StartTime, CPU, WorkingSet64) are read only on the fallback path, after WaitOne has timed out, and only for processes whose SessionId equals the scan's own session.
    - Name filtering happens BEFORE any property that needs a handle, so only Git, agents and shells or tools are opened at all.
  - Test: a script-text test that no handle-needing property appears before the WaitOne, plus the session and name filter before it on the fallback.
- **HF-3 (Codex MED :62, Opus NIT): Cancel is scoped.** `processes:cancel-scan` cancels only the scan the caller started. Return a scan id from scan-stuck, or key on the sender, whichever is smaller. A stale Cancel after a new scan has started must not stop the new one. Pin this with a test.
- **HF-4 (Opus NIT): the InfoTip copy.** It must not say "never listed" where the basic list does list things. Make the copy match the code, and add the new copy to the report's copy table.

## ACCEPTED (record in the report; no code)
These are pre-existing in v1.63.2's kill path, unchanged here, and go in post-2.0-followups.md:
- Codex HIGH :70: a kill is approved by a fresh full scan, which is the v1.48 design.
- Codex HIGH :1475: tree descendants, and a PID reused after validation.
- Codex LOW "frozen" sampling.
- Opus NIT: a kill's second cold scan has no counter.

Also accepted:
- Codex HIGH :1089 (per-command 300 s): the Git Bash `ps.exe` probes run only on the full path and do not touch WMI. Document that.
- Codex MED :123 (abort ends only powershell.exe): the runspace lives inside that process. WmiPrvSE finishes its query on its own.
- Unmount keeping the scan, and the counter restarting at 0 on a remount: cosmetic, document it.
- Basic-marker-first: the script writes it first, by construction.
- The three tests that also pass on v1.63.2: label them as guards in the report.

## Then
Do the full gate set at the new head. That means:
- red→green;
- mutants, including the new guards;
- changed-line coverage;
- the whole suite os=all;
- Windows coverage;
- static;
- the real-Windows proof, including CLM;
- PR #47 Tests.

Also:
- Keep package.json at 1.63.3.
- termpolis-web docs are updated at release time by the lead, not here.
- Watch only through .superpowers/run-status.json: no `gh run watch`, no polling, and always full shas.
- Report in under 300 words.
