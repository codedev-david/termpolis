# Batch 4 landing brief (2026-11-24)

The rules, checks and report format are the same as `batch2-brief.md` and `batch3-brief.md` in this folder. Read them first, and `batch3-report.md`. Below is only what changes. Do NOT push to main.

## Where
- Worktree `C:\Users\DavidEngelhart\repos\termpolis-ci`. Run `git fetch origin`, then `git switch -c batch4 origin/main`. origin/main should be 63f55ba7 (batch 3). If it has moved, use the new tip and say so in the report.

## What, in this order (`git cherry-pick A..B` excludes A; oldest first)
1. ASKFLAKE `23977fb8..3e7fdaa6` (2 commits, t22/askflake).
2. WP7 `9dc50530..533e5c7a` (21 commits, t9/wp7).
3. A possible addendum: VISFLAKE, if the controller sends it before your Linux leg starts.

Notes:
- STAGE_CACHE_VERSION: WP7 sets 10. If main is already at 10 or higher (WP4a/EXP), use main's value + 1. Say what you did.
- WP7 touches the code-graph extractor (codeGraphExtract.ts and its tests). The linear-time timing helper tests carry `TIMED` (120 s). Run them alone on the laptop.

## Laptop checks
Same as batch 3. Also run world-ask's units, and the WP7 timing suites once each, alone.

## Linux (david-linux)
- A new checkout `/home/david/repos/termpolis-b4`, from `refs/batch/b4`.
- Unit suite in 6 shards.
- e2e: world-ask (6b must pass), world-visual, world-engine, world-view, world-platform, world-responsive t1-t3 and t5 (t4 is a known Linux 5K limit; run it once and record it), world-scenarios, world-export, voice-capture, terminal-focus, git-dot.
- Budget: the Linux leg must finish within 2.5 hours. Skip the ×5 repeats this time; CI soaks cover flakiness.
- No process listing of any kind.

## Report
`batch4-report.md`, in the batch 3 format. Return only: the verdict, the head sha, and a one-line count of failures by class.
