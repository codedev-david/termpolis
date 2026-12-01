# Running tests on GitHub Actions (ruling CI-2, David 2026-11-29: "offload all runners to GitHub Actions")

Nothing heavy runs on the laptop any more: no vitest (single files included), no coverage, no mutants, no lint,
no typecheck, no e2e. `.superpowers/locked_run.sh` is retired for packages. The repo is public, so runners are
free and run in parallel on clean machines.

## The loop
1. Commit what you want tested and push it. Use your batch branch for real commits. For a red test or an
   experiment you do not want in the branch's history, push to `wip/<pkg>-<n>` (throwaway; delete it after).
2. Dispatch the "Unit run" workflow from main; it checks out the ref you give:

       gh workflow run unit-run.yml -R codedev-david/termpolis --ref main \
         -f ref=<sha or branch> -f os=<ubuntu-latest|windows-latest|macos-latest|all> \
         -f files="tests/electron/a.test.ts tests/b.test.tsx" -f vitest_args="--retry=0" \
         -f label="<PKG> <what>"

   - whole suite: leave `files` empty. Coverage: `-f vitest_args="--coverage --retry=2"` on windows-latest (the
     gated OS). A partial run with --coverage fails the global thresholds, so for changed-line coverage of a few
     files add `--coverage.thresholds.lines=0 --coverage.thresholds.functions=0 --coverage.thresholds.branches=0
     --coverage.thresholds.statements=0 --coverage.include=src/x.ts` and read coverage/coverage-final.json from
     the artifact.
   - `-t "name"` works in vitest_args (quoted).
   - lint + typecheck: `-f task=static`.
   - mutants: commit a JSON list (format at the top of .github/scripts/run-mutants.cjs: id, file, find, replace,
     optional occurrence, tests) to the ref, then `-f mutants=<path in ref> -f shards=6` (os defaults to ubuntu;
     pick windows-latest for Windows-only guards). Each shard runs its tests unmutated first; red baseline =
     "invalid". The summary job's step summary and artifact `mutants-summary` hold killed/survived/invalid.
3. Find your run: `gh run list -R codedev-david/termpolis -w unit-run.yml -L 15 --json databaseId,displayTitle,status,conclusion`
   (match your label). Wait: `gh run watch <id> -R codedev-david/termpolis --exit-status` (run it in the
   background and keep it live; never end a turn with nothing running). Failures: `gh run view <id> -R
   codedev-david/termpolis --log-failed`. Files: `gh run download <id> -R codedev-david/termpolis -D <dir>`.
4. Dispatch independent runs at once (red tests, mutants, coverage, other OSes): they run in parallel.

## Still allowed locally
git, reading files, editing, `gh`. Nothing that runs node on the test suite, tsc or eslint.

## Unchanged
- e2e soaks: e2e-soak.yml as before.
- test.yml on a branch: a CI-1 draft PR "CI: <PKG> ... (do not merge)", closed after the run.
- Evidence rules: red then green with the run ids as evidence, mutants, 100% changed-line coverage.

## david-linux (linked machine), 2026-11-29: Codex reviews only (David: "just use codex on that machine")
Clone at ~/tp-ci/repo. Through the termpolis MCP tool `linked_machines` (machine david-linux, cwd ~/tp-ci/repo).
- The LEAD runs the Codex reviews there (and Gemini/Antigravity reviews when a second outside read is needed; David 11-29: "you can use Gemini Antigravity as well as Codex"); package agents send jobs to it only when the lead asks, for their own package's Codex delta review (2026-11-30). All test runs stay on GitHub Actions.
- Codex's sandbox there has no network: first a gemini job (write true) runs `git fetch origin <branches>`, then a
  codex job (write false) reviews the fetched sha with `git diff`/`git show`. Claude there is not used.

## Watching runs: read the shared status file, never poll the API (2026-11-30)
The account's GitHub API limit (5000/hour) is shared by every package. `gh run watch` polls every 3 s and nine watchers
emptied it on 11-29. Rules:
- NEVER `gh run watch`, and never loop `gh run view`/`gh run list`.
- The lead's poller writes `.superpowers/run-status.json` (the last 200 runs: databaseId, displayTitle, status,
  conclusion, headSha) every 120 s, time in `.superpowers/run-status.stamp`. Read it from your worktree at
  C:\Users\DavidEngelhart\repos\termpolis\.superpowers\run-status.json (e.g. node -e or jq). To wait, a background
  loop that re-reads the FILE every 120 s is fine.
- Spend API calls only on: dispatching (`gh workflow run`), one `gh run list -L 5` to find your new run id, and ONE
  `gh run view <id> --log-failed` / `gh run download <id>` after the file says a run completed.

## Waiting: PowerShell only, ONE waiter per agent (2026-11-30, David hit "too many consoles in use, max consoles is 128")
Git Bash (MSYS) allows 128 consoles across every bash on the PC, and each long-lived background bash loop holds one.
Our waiters filled it, and David could not open a terminal. Rules:
- Background waits run in the PowerShell tool (run_in_background), never in Bash. Example:
  `while ($true) { $r = Get-Content C:\Users\DavidEngelhart\repos\termpolis\.superpowers\run-status.json -Raw | ConvertFrom-Json; $m = $r | Where-Object { $_.databaseId -in 111,222 }; if (@($m | Where-Object status -ne 'completed').Count -eq 0) { $m | Format-Table databaseId,conclusion; break }; Start-Sleep 120 }`
- At most ONE live waiter per agent, covering all its runs. Stop every other background bash loop at once (TaskStop).
- Short one-shot Bash commands (git, gh) stay fine.
- The poller is now .superpowers/run-status-poller.ps1 (PowerShell).
