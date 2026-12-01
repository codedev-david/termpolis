# Batch 3 landing brief (2026-11-24)

The rules, checks and report format are the same as `batch2-brief.md` in this folder. Read it first, along with `batch2-report.md`. Below is only what changes. Do NOT push to main.

## Where
- Worktree: `C:\Users\DavidEngelhart\repos\termpolis-ci`.
- Run `git fetch origin`, then `git switch -c batch3 origin/main`. origin/main should be 23977fb8, which is batch 2. If it has moved, use the new tip and say so in the report.

## What, in this order (`git cherry-pick A..B` excludes A; oldest first)
1. E2EFIX `0abe6cab..f394abf6` (5 commits, t20/e2efix). It goes first, so the Linux e2e run gets its checkout-scoped global setup.
2. WP4a `8d54d233..b0ba1a40` (19 commits, t5/wp4a).
3. EXP `9dc50530..d7f0cd02` (35 commits, t11/exp).

Likely conflicts:
- src/main/world/*: WP4a and EXP both touch it, and WP3 (already on main) did too.
- src/main/index.ts.
- e2e/world-scenarios.spec.ts.

Both sides' behaviour must survive. Record every conflict in the report.

**STAGE_CACHE_VERSION:** WP4a and EXP may each bump it. Keep the highest value and add 1 if they collide. Say what you did.

## Laptop checks
Same as batch 2:
- the 3 typechecks;
- eslint on the touched files;
- vitest on every touched or added test file, with main* suites alone;
- mainThreadScan and endpointActivityGuard, each alone;
- 100% coverage on the Lumopolis files the batch touches.

Also build the export page and report the size of world-export.js. It was 736,871 bytes on the EXP branch.

## Linux (david-linux)
It was offline for about an hour today. On a refusal or no answer, retry every 5-10 min. If it is still unreachable once the laptop checks are done, report "READY pending Linux", as in batch 2.

1. Push `refs/batch/b3`, then fetch it in its own checkout `/home/david/repos/termpolis-b3`. Clone it if it's missing; never use the batch 2 or e2efix checkouts. Run `npm ci` only if the lock changed, then `npm run build`.
2. Unit suite in 6 shards. Rerun any failure once, alone, and classify it.
3. e2e under xvfb-run, 1 worker, PATH without ~/.local/bin:
   - world-platform, world-view, world-visual, world-responsive, world-ask, world-scenarios (without WORLD_SCENARIO_HUGE), world-export (if it exists), voice-capture, terminal-focus, git-dot.
   - world-platform 9 is PRE-EXISTING. Run the tests after it with `--grep`.
   - world-responsive tests 2 and 3 are the ones E2EFIX targets: they must pass. Run each of them with `--repeat-each=5 --retries=0`, and report the counts.
4. No process listing of any kind on the box (no ps, pgrep or /proc scans). E2EFIX's global setup does its own anchored pkill of this checkout's app only; that is expected.

## Report
Write `batch3-report.md` in the batch 2 format. Return only:
- the verdict;
- the head sha;
- a one-line count of failures by class.
