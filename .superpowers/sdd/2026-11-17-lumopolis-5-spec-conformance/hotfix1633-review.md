# Hotfix 1.63.3 review

## Opus re-review (4ed09c44)

Scope: `git diff v1.63.2...origin/release/1.63.x` (head 4ed09c44), files read with `git show`. Read-only. Nothing was run on the laptop: no scan, no PowerShell, no tests. Earlier rounds: `hotfix-1633-review.md` (Opus R1) and `hotfix1633-codex-review.md`.

**Verdict: LAND AFTER FIXES.** The code is sound. I-1 is a gate to clear before the tag, and I-2 is a one-line docs and notes fix. The rest can follow.

### BLOCKING
None.

### IMPORTANT
- **I-1 The CLM path has not run green on a real lockdown, and the only place it can run is the tag.** `tests/electron/lockdownProofGate.ts:16-19`, `.github/workflows/test.yml:153-161`. Every hotfix1633 Unit run is still queued or was cancelled ("R2 green @ ac1a227b" is queued, "final os=all @ 4ed09c44" was cancelled), and "clm lockdown diag" failed. test.yml runs only on main and through workflow_call. The hand-run `unit-run.yml` (on main) sets no `TERMPOLIS_LOCKDOWN_PROOF`, so a Windows whole-suite Unit run at 4ed09c44 will go red by design ('refuse'). Scenario: the first real check of the cmdlets-only script happens in the tag's Tests run. If it fails there (for example, `CreationDate` comes out of ConvertTo-Json as `{"value":"/Date(..)/","DateTime":..}` instead of the bare string, so `wmiDate` returns 0 and `created` reads 0), the release goes red and needs 1.63.4. Fix: before tagging, wait for "R2 green @ ac1a227b" (the script is the same as at 4ed09c44, because only tests and the workflow changed after it) and confirm the CLM test passed. Then either let unit-run pass the opt-in when `files` is the proof alone, or give it `--exclude` for the proof in whole-suite Windows runs. Optional hardening: let `wmiDate` (`stuckProcesses.ts:694`) also accept `{value: "/Date(n)/"}`.
- **I-2 On a CJK code page, CLM can break the whole scan, not only show U+FFFD.** `stuckProcesses.ts:842-849`, `docs/DOCUMENTATION.md:315`. The CLM console stays on its OEM code page. In CP932, CP936 and CP950 a double-byte character's trail byte can be 0x5C. Node decodes the lead byte as U+FFFD and the trail byte as `\`, which then escapes the next character. Scenario: a Japanese managed PC in CLM, where any process (in any session) has `…\ソフト…` or `表` in its command line. The JSON comes out as `\�` → SyntaxError → "PowerShell returned a list that could not be read", and nothing is listed. That is no worse than 1.63.2 (which listed nothing), but the docs and the planned Known-limits line understate it. Fix now: reword the line, e.g. "on a Chinese, Japanese or Korean code page the scan can fail". Later: run CLM under `cmd /d /c chcp 65001>nul & powershell …`, or escape non-ASCII with string methods, which CLM allows on core types.

### NIT
- N-1 CLM has no WMI fallback (`:842`). A CLM PC with slow WMI waits the whole 300 s and then fails. That is the audience most likely to have slow WMI. Follow-up: `Get-CimInstance -OperationTimeoutSec`, plus a hashtable-only basic list.
- N-2 The claim "no StartTime/TotalProcessorTime for other processes" is slightly broad. The FullLanguage basic list (`:916-917`) still opens processes in its own session that it names (Git, agents, frozen shells, Termpolis). That is the user's own processes, never lsass. WorkingSet64 and SessionId come from the snapshot. This is fine; only the wording overstates it.
- N-3 Release notes come from `gh release create --generate-notes` (`release.yml:59`). The Known-limits line exists nowhere in the repo, so it has to be added to the draft by hand.
- N-4 `slice(0, 4000)` (`:723`) can leave a lone high surrogate. FullLanguage's `Substring` behaves the same way, so the two paths stay consistent. The kill check never compares cmd.
- N-5 A window closed mid-scan leaves its waiter in the set (`stuckProcessIpc.ts:63`), so another window's Cancel no longer aborts the run, which goes on to 300 s at most. A window that cancels while another waits and then presses Scan joins the old run, and its counter restarts at 0.
- N-6 When this reaches main, test.yml on main needs the same `--exclude` and lockdown step, or main's Windows suite fails with 'refuse'.

### Checked and fine
- Both modes: the `LanguageMode -ne 'FullLanguage'` check works under CLM. The CLM branch uses only cmdlets, hashtables, string concatenation and `-notlike`. `-or` short-circuits before WaitReason. The FullLanguage-only types sit in the unreached else branch.
- Dates: FullLanguage and the basic list both take `ToUniversalTime() - [datetime]'1970-01-01'`, and PS 5.1's JavaScriptSerializer writes UTC ms. Neither depends on the time zone. The proof asserts the two paths are at most 1 ms apart. The ISO path applies only to PS 7, which is never used.
- Arrays: `-InputObject @($r)` and an ArrayList always give an array. An empty result gives `[]`, which leads to the "could not find itself" warning and no crash. Null rows are skipped. The basic marker contains no `[`.
- Parse: user and kernel CPU are summed. A `t` field wins over `d`. Values stay under 2^53.
- Cancel: the cancel is posted after the exec and handled in order, so `running` holds the id. A late result is dropped. `inFlight === run` and per-sender waiters stop a stale Cancel or another window's Cancel. The renderer's seq drops a late answer.
- Handles: the normal path and CLM read only Id and Threads from Get-Process. Everything else comes from WMI.
- Lockdown proof: it runs only on GitHub-hosted Windows with the opt-in. It unlocks once the mode line is out, in `finally`, and in `afterAll`. A second test checks the policy is gone and a fresh PowerShell is in FullLanguage. It is not vacuous: it asserts mode, ppid, created, CPU and the non-ASCII child. The FullLanguage proof still runs in the coverage step of the same job. `--exclude` adds to the config's exclusions.
- release.yml is unchanged, so the single signing run is untouched. A failing proof blocks it, as it should.
- Copy: the counter, Cancel, BASIC_NOTE, the InfoTip ("never listed in a full scan") and DOCUMENTATION.md:315 match the code.
- Complaint: on a FullLanguage PC, a WMI wait over 120 s now gives a full list within 180 s, or else a basic list, instead of an error. On CLM, where 1.63.2 showed an empty list, it now gives a full list (subject to I-1 and I-2).

## Opus R3 delta review (3f22ae9f)

Scope: `git diff 4ed09c44 3f22ae9f` (red e325103e, green 3f22ae9f), read with `git show`/`git diff` only. Nothing was run. CI state not checked (git only). Written independently, then compared with Codex R3 (hotfix1633-codex-review.md).

**Verdict: LAND AFTER FIXES.** Items 2, 3, 4, 5, 7 and 8 are correct. Item 1 holds for `n`/`c` but has two gaps. The FullLanguage path has not regressed.

### BLOCKING
None.

### IMPORTANT
- **I-1 A CLM timeout no longer reads as a timeout.** `stuckProcesses.ts:1224`. `'TERMPOLIS-ROWS'` is printed before Get-Process, so a CLM run that is killed at 300 s always has the marker in stdout, and the "took longer than 300 seconds" branch is skipped. Scenario: a CLM PC with slow WMI (the case documented at DOCUMENTATION.md:315). After 5 minutes it shows "PowerShell returned nothing". If the kill lands while rows are printing, a cut list is shown as complete, with at most "One process could not be read". That feeds Codex's HIGH (orphans from missing parents). Fix: treat `killed`/`signal`/timed-out as a timeout even when the marker is present. When `dropped > 0`, mark nothing orphaned, as MSYS_UNKNOWN does.
- **I-2 Not every CLM byte is ASCII yet.** `:921`, `:895`. `d = $w.CreationDate` is not sanitised. If PowerShell wraps it (the shape item 6 now parses), its `DateTime` note is a localized long date. It is the same in every row, so one bad date drops every row, and the scan fails with "could not be read". Separately, `-replace` ignores case, so İ (U+0130) and the Kelvin sign (U+212A) fold into `\x20-\x7E` and survive. Fix in one place: `(ConvertTo-Json -Compress -InputObject @{…}) -creplace '[^\x20-\x7E]','?'` around the whole row. The JSON's own structure is ASCII, and CLM allows the operator.

### NIT
- N-1 `cutCommandLine` at 3999 (`:703`) slips under `cmd.length >= MAX_CMDLINE_CHARS` (`:686`, `:541`). A cut harness line then shows the harness instead of the command. This affects display only.
- N-2 The cleanup (`test.yml:169`) does fail when the value remains: GitHub runs `CALL`, and `exit /b 1` propagates. But a `reg query` that fails for any other reason (access denied) counts as "absent". Matching on "unable to find" would close that.
- N-3 The gate (`lockdownProofGate.ts:24`) matches on the display name only. It is narrow enough: 'Tests' and 'Release' still refuse, and the match is case-sensitive.
- N-4 The in-app help (`ProcessesSettings.tsx:424`) still promises a basic list under CLM.

### Checked and fine
- CLM constructs: the marker literal, `'' +`, `-replace`, hashtable literals and per-row `ConvertTo-Json -Compress` are all allowed. CR/LF are in the replaced range, so a row cannot be split. A null CommandLine becomes `''`.
- FullLanguage: only the anchored Git regex and the surrogate cut changed. The marker check needs a line of its own, so it never matches inside the array or the basic list.
- Waiters: one 'destroyed' listener per window. `leave` removes the listener, then aborts and nulls `inFlight` when no waiter is left. `finally` detaches every waiter. A new join after an abort always gets a fresh run. I found no race.
- The red tests fail at 4ed09c44: missing exports, listener count 0, the CLM_PASS string, and 'Unit run' gives 'refuse'.
- Complaint: FullLanguage is fixed (from R1/R2). CLM is fixed when WMI answers within 300 s, subject to I-2. With slow WMI it still fails (follow-up logged), now with the wrong message (I-1).
