# Hotfix 1.63.3 Codex reviews

## Round 1 (Codex, job d07a14d72cfc13ab-c52637d1b24c, 5d138591) — HOLD
- HIGH stuckProcessIpc.ts:70. The kill IPC accepts targets without checking what the renderer saw. A fresh full scan can approve a PID that came from a basic list. The fresh-basic guard holds only when the recheck also falls back. Probe: send a PID and creation time from a basic list, then have the recheck return a full snapshot that classifies it.
- HIGH stuckProcesses.ts:1475. A kill extends to descendants that were not in the scan the person saw. It then signals by PID alone, so the PID can be reused after validation. Probe: add a child after the person confirms, or replace a validated PID before it is terminated.
- HIGH stuckProcesses.ts:1089. The 300 s timeout is per command, not per scan:
  - PowerShell and netstat run at the same time, and the Git Bash probes can then take another 300 s.
  - The stopwatch leaves out PowerShell's start-up, so a 3–10 s launch puts the fallback at about 183–190 s, plus the time to write the output.
  - A slow Get-Process can use up the budget before `WaitOne(0)` takes a late answer.
- MED stuckProcessIpc.ts:62. Cancel aborts the current global scan without checking the sender or the run id, and it cannot stop a concurrent kill's separate recheck.
- MED procHost.ts:123. Abort ends only the direct executable. On fallback the runspace's output is flushed and the exit is forced, so nothing guarantees cleanup of descendants or of the WMI provider's work. The client settles before the host acknowledges.
- MED ProcessesSettings.tsx:248. Unmount clears the interval but leaves the scan running. Reopening the tab and pressing Scan joins that run and resets the wait counter shown. A kill also triggers a refresh, although the copy says only Scan or Refresh does.
- LOW stuckProcesses.ts:1369. "Frozen" combines one suspension sample with the process age.
- MED stuckProcessesWindowsProof.test.ts:30. The proof sleeps before CIM and bypasses the proc host. Windows execution is unverified on Linux.
