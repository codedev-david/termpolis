# Hotfix 1.63.3 review

## Round 1 (Opus, 5d138591)

Scope: `git diff v1.63.2..5d138591 -- src tests docs package.json`, read at the head. Read-only; nothing was run on the laptop.

**Verdict: SHIP AFTER FIXES** (I-1 and I-2 before tagging; the rest can follow in 1.63.4 or main).

### BLOCKING
None found.

### IMPORTANT
- **I-1 Constrained Language Mode turns every scan into "PowerShell returned nothing".** `src/main/stuckProcesses.ts:843,859,862`. `[Diagnostics.Stopwatch]::StartNew()`, `$h.AsyncWaitHandle.WaitOne(...)`, `[Math]::Max`, `[Console]::Out.Write/Flush` and `[Environment]::Exit` are method calls on non-core types, outside any `try`. On a WDAC/AppLocker PC in CLM, WaitOne throws, the `if` never runs, the else's Console.Out.Write is blocked too, and stdout stays empty. v1.63.2's script kept its only non-core calls inside `try`, so it still produced the WMI list there. That is a regression for exactly the managed-PC audience this hotfix targets. CI runners and this laptop are FullLanguage, so no test covers it. Fix: if `$ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage'`, run the 1.63.2 body unchanged. Emit the basic list through pipeline output (`Write-Output`) rather than `[Console]::Out`.
- **I-2 A new per-process handle read on every scan.** `stuckProcesses.ts:855-856`. The Get-Process loop now reads `$p.StartTime` and `$p.TotalProcessorTime` for every process in every session (lsass and services included), on every scan, including the normal WMI path that throws `$b` away. Under .NET Framework each read opens the process (OpenProcess with query rights). 1.63.2 never did this. It goes against the brief's "Do NOT add any new enumeration path" and the v1.54.3 EDR-clean posture. Fix: build `$b` only in the fallback branch, and only for `$p.SessionId -eq` the current session.

### NIT
- N-1 `kill()` (`ProcessesSettings.tsx:315`) waits on main's fresh full scan (`stuckProcesses.ts:1435`, no signal) and then runs `load()`, a second cold scan. On a slow box that is up to about 6 minutes with no counter and no Cancel.
- N-2 Basic detection (`:1107`) trusts that the marker comes first. If a stray line came first, the basic records (ppid 0, cmd '') would be classified as a full list and shells would be marked orphaned. -NoProfile makes this unlikely. Rejecting records with no `p`/`c` would be a cheap guard.
- N-3 `processes:cancel-scan` (`stuckProcessIpc.ts:62`) aborts the shared, coalesced scan, so Cancel in one window also cancels another window that is waiting on it.
- N-4 Unmounting the tab does not cancel the scan in main. A remount joins the scan still in flight, and its counter starts again at 0.
- N-5 The header InfoTip's "never listed" wording is not true of the basic list, which shows the user's own agents and git by name. BASIC_NOTE does say "found by name". Agents hosted in node (npm Claude, Gemini) are missed by name.
- N-6 `README.md:510` ("Scans only when the tab opens or on Refresh") was already stale before this hotfix. termpolis-web `docs.html` has not been updated.
- N-7 Three of the new tests pass on v1.63.2: "a signal nobody aborted changes nothing", "a full scan carries no basic list" and "an abort after the call settled posts nothing". They are guards, not red tests. Every behaviour change still has a real red test.
- N-8 `stuckProcessesWindowsProof` proves `Exit` while a runspace thread sleeps, not while one is stuck in a real DCOM call. If Exit ever hangs, the 300 s backstop still returns the basic list, because stdout contains `[`.

### Checked and fine
- 1 Timings: PowerShell start (3-10 s), plus the 180 s counted by the Stopwatch, plus Get-Process, stays under the 300 s backstop. It would only break if PowerShell took about 110 s just to start.
- 2 Kill safety: the basic view has no kill controls. Main refuses every target when its fresh scan is basic. Stale results are dropped by scanSeq.
- 3 Cancel: the runspace runs inside powershell.exe and WMI goes over DCOM, so there are no child processes. The abort kills both powershell.exe and netstat. The proc host handles messages concurrently. A late result is dropped. The `inFlight === run` guard protects the next scan.
- 4 Renderer: the results, catch and finally of `load()` are all gated on seq. `cancelScan` bumps seq.
- 5 PS 5.1: ConvertTo-Json -InputObject on an ArrayList gives an array, and the BOM is removed by trimStart. CLM is the exception (I-1).
- 7 DOCUMENTATION.md:315 matches the code.
- 8 package.json and both package-lock fields are at 1.63.3, and the docs entry follows v1.63.2's pattern. No stray 1.63.2 remains outside comments.
