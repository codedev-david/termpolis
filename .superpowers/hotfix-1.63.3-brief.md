# Hotfix 1.63.3 brief (2026-11-29): Settings ▸ Processes scan times out

## The report
David, on his managed Windows laptop, v1.63.2: Settings ▸ Processes ▸ Scan shows
"Could not list processes: Windows took longer than 120 seconds to answer. Press Scan to try again."
Thrown at src/main/stuckProcesses.ts:1020 (`SCAN_TIMEOUT_MS = 120_000` at :182; the script is
WINDOWS_SCAN_SCRIPT at :786). The file is identical on v1.63.2 and main.

## What is already known (memory, v1.61.3)
- On this laptop the FIRST WMI/CIM call a new process makes stalls 33–42 s (Get-WmiObject too); later calls in
  the same process take ~0.1 s. PowerShell itself takes 3–10 s to start. Children inherit BELOW_NORMAL from the
  proc host; the script raises itself back to Normal (a test allows exactly one setPriority path).
- 60 s failed under load, so 1.61.3 raised it to 120 s. Now 120 s fails too. The laptop is under heavy load
  right now (several test suites), which is a likely aggravator but not an excuse: a user's machine can be busy.

## Hypotheses to settle FROM THE CODE (do not measure the scan on this laptop, see the EDR rule)
1. Queueing: does the scan wait behind other proc-host work (execCaptureOffThread / the proc host's call queue,
   concurrency limits, a git-status poll), so the 120 s includes time before PowerShell even starts? If so, that
   is a bug: the scan's clock should start when its PowerShell starts, or the scan should not queue.
2. One cold PowerShell + cold WMI per press: a Refresh pays the full stall again. A PowerShell kept warm for the
   life of the open Processes tab (started on the user's Scan press, never in the background, ended when the tab
   closes or after a few idle minutes) would make every later Refresh ~instant. Weigh the complexity honestly.
3. A hard 120 s cut-off with no feedback. The renderer can show "Waiting on Windows… 47 s. Managed PCs can take a
   few minutes for the first scan." with a working Cancel, and the ceiling can rise (e.g. 300 s), so a slow box
   finishes instead of failing.
Pick the fix that makes the scan finish on a slow managed box, with evidence for each claim. Likely 1 (if real)
plus 3; 2 only if it stays small and safe. Do NOT add any new enumeration path, do not move the scan to launch or
background, and do not remove the user's explicit Scan press (v1.54.3 "Scan-only Processes" and its CI gates:
endpointActivityGuard and friends must stay green).

## Where the work happens
- Main carries unreleased 2.0 work and must NOT be released. Create branch `release/1.63.x` from the tag v1.63.2
  in a new worktree `C:\Users\DavidEngelhart\repos\termpolis-hotfix` (`git worktree add`). It needs no
  node_modules: every test, lint and typecheck runs on GitHub Actions (below). Never npm install / npm ci here.
- Bump package.json (and package-lock.json's two version fields, plus any other place the release checks for the
  version: read release.yml and scripts/ for version checks) to 1.63.3, add the changelog/release-notes entry the
  repo uses for patches (look at how v1.63.2 did it: `git show v1.63.1..v1.63.2 --stat`).
- Read release.yml end to end and report anything that assumes the tag sits on main (ancestry checks, website
  sync, version-on-main checks). Do not change release.yml unless something blocks a tag on release/1.63.x;
  report it instead.
- Commit style: lowercase `processes:` subject that states the behaviour; trailer
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Push `release/1.63.x` (fast-forward only).
- **Do NOT push any tag, create a release, or draft one.** The lead tags after David confirms signing quota.

## Testing: GitHub Actions only (nothing heavy on the laptop)
- Red/green, single files, the whole suite, coverage: the "Unit run" workflow. Dispatch from main (it checks
  out your ref):
  `gh workflow run unit-run.yml -R codedev-david/termpolis --ref main -f ref=<sha> -f os=<windows-latest|all|...> -f files="tests/electron/stuckProcesses.test.ts" -f vitest_args="--retry=0" -f label="HOTFIX red 1"`
  then find it with `gh run list -R codedev-david/termpolis -w unit-run.yml -L 10 --json databaseId,displayTitle,status,conclusion`,
  wait with `gh run watch <id> -R codedev-david/termpolis --exit-status`, read failures with
  `gh run view <id> -R codedev-david/termpolis --log-failed`, results with `gh run download <id> -R codedev-david/termpolis`.
- Lint + typecheck: same workflow with `-f task=static`.
- Mutants: commit a JSON list to the ref (format in .github/scripts/run-mutants.cjs) and dispatch with
  `-f mutants=<path> -f shards=4 -f os=windows-latest` where the guard is Windows-only.
- The real-machine Windows test "on this machine (read-only)" in tests/electron/stuckProcesses.test.ts may run on
  GitHub's windows runner (not this laptop): use it there to time the real scan, and report the numbers.
- Finish with: the whole suite on all three OSes (one dispatch, `-f os=all`, with `--coverage` on Windows as
  test.yml does: dispatch os=windows-latest with vitest_args="--coverage --retry=2" separately), plus a CI-1 draft
  PR "CI: HOTFIX 1.63.3 (do not merge)" from release/1.63.x into main to run test.yml as the release would; close
  it after the run, never merge it.

## Rules
- Red test first for every behaviour change (named), then the fix, then green; mutation-test the new guards; 100%
  coverage of changed lines (the repo's gates: lines 97 / fn 96 / branches 95 / stmts 96 must still hold).
- EDR (monitored corporate laptop): never run the scan, Get-CimInstance/Get-WmiObject, Get-Process, tasklist,
  wmic, netstat or any process/network enumeration on this laptop; no credential-store or credential-file reads;
  no credential-signature words on command lines. Timing `powershell -NoProfile -Command 1` is allowed.
- Copy in the UI must match what the code does (project_v1_48_processes: "listed ≠ stuck").

## Report (under 300 words)
Root cause with evidence (which hypotheses held), the fix, commits, red-then-green test names, mutants, coverage,
run ids (unit-run and the CI-1 PR's Tests), the release.yml findings, and the pushed sha of release/1.63.x.
Then a one-paragraph plan for bringing the same fix to main (cherry-pick; stuckProcesses.ts is identical there).

## Signing budget (David, 2026-11-29)
David approved the signatures for this fix (extra ones cost money, so do not waste them). A release run spends two eSigner signatures (the
inner Termpolis.exe and the NSIS installer, release.yml:232 and :413), and a Windows leg re-run spends them again.
So the tag gets exactly one attempt: before the lead tags, everything that can fail must already be proven green on
release/1.63.x: the CI-1 PR's full Tests (all jobs), the whole suite on all three OSes, task=static, and every step of
release.yml that runs BEFORE "Sign inner Termpolis.exe (Windows)" in the Windows leg (read it and list them; if one
can fail on this branch, say how you proved it won't). Add that list to your report.
