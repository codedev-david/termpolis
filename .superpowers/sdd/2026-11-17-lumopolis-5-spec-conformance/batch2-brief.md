# Batch 2 landing brief (2026-11-24)

You land five approved work packages onto origin/main, prove them on Windows (laptop) and Linux (david-linux), and write `batch2-report.md` next to this file. You do NOT push to main. The controller fast-forwards main after reading your report.

Read `batch1-report.md` in this folder first: it is the previous landing, written the way your report should be, and it lists the environment traps already found on Linux.

## Where
- Landing worktree: `C:\Users\DavidEngelhart\repos\termpolis-ci`. It is on local branch `batch1` at 0abe6cab = origin/main. Run `git fetch origin`, then `git switch -c batch2 origin/main`. If origin/main has moved past 0abe6cab, use the new tip and say so in the report.
- Its node_modules is a junction. Never delete it, never `git clean -x`, never npm install, never npx.

## What, in this order (cherry-pick each range oldest first; `git cherry-pick A..B` excludes A)
1. AGT   `9dc50530..22e31f1b`  (3 commits, branch t14/agt)
2. UI    `9dc50530..40413626`  (20 commits, t12/ui)
3. SHELL `85d95ec2..75f79eab`  (2 commits, t19/shell). Lands after UI because both edit App.tsx.
4. WP3   `9dc50530..4a2d0aa0`  (13 commits, t6/wp3)
5. PRC   `5838418f..a212d491`  (14 commits, t16/prc)

Conflicts: resolve them so that BOTH sides' behaviour survives (each side is a reviewed, approved change). Likely spots: App.tsx (UI and SHELL), src/main/index.ts (AGT's read-only agent launch and PRC's proc-host labelling, and WP3's world:get/compile/relayout error shape), worldClient.ts. Record every conflict in the report: the file, the two sides, how you resolved it. If a conflict needs a product decision, not a merge, stop that range, leave the earlier ranges committed, and report BLOCKED with the details.

Do not add commits of your own unless a resolution or a test needs one. A fix that is more than conflict resolution goes in the report as a finding, not into the batch.

## Laptop checks (Windows)
Environment for vitest: `unset PROMPT_COMMAND TERMPOLIS_LIMIT_CHOOSER`, prepend `/c/Program Files/Git/cmd` to PATH. Run tools via `node node_modules/...` (vitest, tsc, eslint). Run main* suites ALONE, one per process. No full suite on the laptop.
- typecheck: node, web, test configs: 0 errors.
- eslint on the touched files: 0 errors.
- vitest on every test file the batch touched or added, plus mainThreadScan and endpointActivityGuard (alone). The laptop's Electron binary is 30.5.1 while package.json pins 43: that is known, ignore Electron-version-only failures but name them.
- Coverage: the Lumopolis files the batch touches stay at 100%.

## Linux (david-linux)
Use the `mcp__termpolis__linked_machines` tool (write=true; poll results with waitSec ≤ 50). At most 2 jobs run at once across ALL agents and one is taken by another agent, so run ONE job at a time. A refusal for the cap means wait and retry, not fail. Each job has a 900 s limit: start long runs detached (nohup, log to a file) and poll the log in later jobs. Use the Gemini agent there (Claude needs a re-sign-in; Codex has no network). Gemini puts commands longer than ~40 s in the background on its own, so start scripts detached and poll their logs.
1. Push the batch to a hidden ref: `git push origin batch2:refs/batch/b2` (a ref, not a branch: it starts no workflow). On Linux fetch it (`git fetch origin refs/batch/b2` then detached checkout of FETCH_HEAD), `npm ci` only if the lock changed, `npm run build`.
2. Full unit suite in 6 shards (as in batch 1). Rerun any failing file alone once and classify it.
3. The PRC POSIX real-process tests, by name: `tests/electron/procHost.exit.process.test.ts`, `procHost.process`, `secondOpinionDeliver.process` (find exact paths). They MUST pass; they have never run on POSIX before.
4. e2e under xvfb-run, 1 worker, PATH without ~/.local/bin (so the real claude can't shadow the mock agents): world-platform, world-view, world-visual, world-responsive, world-ask, voice-capture, voice-noise-gate, terminal-focus, git-dot.
   - Known pre-existing failures, under a root-cause fix by another agent right now: world-platform test 9 ("Design something new", a sidebar modal overlay blocks the click) and world-responsive test 2 ("page closed"). If those two fail the same way, mark them PRE-EXISTING and run the tests behind them too with `--grep` so they aren't skipped by the serial describe (batch 1 never ran world-responsive 3-4 and world-platform 10; this time run them).
   - Any other failure: rerun the spec once at the batch AND once at baseline 0abe6cab to classify it (caused by the batch / pre-existing / environment).

## Report (batch2-report.md)
Verdict first: READY TO LAND, or NOT READY with the blocking items. Then: head sha and base; the commit list with counts per range; every conflict and its resolution; laptop results with numbers; Linux results per shard and per spec with numbers; each failure with its class and evidence; what never ran. Keep it under ~120 lines. Return to the controller only: the verdict, the head sha, and a one-line count of failures by class.

## Rules that bind you
- Never push to main, never force-push, never git stash, never `git add -f`, never commit postcss.config.js, src/renderer/src/index.css, tailwind.config.js, film-bugs-report.md or .superpowers/.
- Commit messages you write (only for resolutions, if any): start with "lumopolis: " and end with the line "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>", LF endings, via `git commit -F <file>`.
- Do not dispatch subagents.
- This is a monitored corporate laptop: no process listing (ps, tasklist, Get-Process, pgrep, wmic), no netstat/Get-NetTCPConnection, no reads of credential stores or of other apps' credential files, and never put words like password, credential, token, secret, oauth or keyring in a command line or grep pattern. On Linux the same applies to anything you'd run there to inspect processes: rely on logs and exit codes.
