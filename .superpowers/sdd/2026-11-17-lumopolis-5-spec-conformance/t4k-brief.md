# T4K: world-responsive t4 fails on Linux at 5120x2880

## Symptom
- Test `e2e/world-responsive.spec.ts:1151`, "a folder past the map's cap: its files note keeps clear of the legend, open or shut, and of a card". It is WP4a's test and is now on main at 63f55ba7.
- On david-linux (xvfb, drawn in software) it fails at the 5120x2880 layout, both in batch 3 and at the WP4a tip b0ba1a40. Details are under "Failures" and finding 4 in batch3-report.md, in this folder:
  - Batch, both tries: soft expect "the pane settled" is false, after the card opens inside a district (spec 1214/1217/784/240).
  - WP4a tip: page.screenshot "Protocol error (Page.captureScreenshot): Unable to capture screenshot" (spec 197, called at 1086) on the second notice pass at 5K.
- Main CI run 45438830332 (63f55ba7) is in progress. When it finishes, check whether t4 fails on the GitHub runners too: Linux e2e-full, e2e-windows and e2e-lumopolis-macos. The macOS job is a reduced run and uses REDUCED_SPLIT_AT.
- The release bar is zero failing or flaky tests on 3 OSes. Do not raise timeouts, add retries or drop 5K from what's checked unless the evidence shows the check itself is wrong.

## Questions
- Is a frame inside a district of thousands of parts at 5K, drawn in software, slower than it should be?
  - A user would feel that too, on a 5K screen without a usable GPU, a VM or remote desktop.
  - If so, fix it in the product. For example: does the renderer draw at full devicePixelRatio at 5K in software when it could cap the pixel count, the way quality tiers do? Check what the engine already does for software rendering (askflake's 3e7fdaa6 adds software detection and throttling on the t22/askflake branch, not yet on main).
- Or does the test ask for something a software 5K frame can't do in the time, when the other 5K checks already have an exception (the e49ffd84 pattern, the card at 5K)? In that case, align t4 with how the other 5K tests in this spec handle it, and say why that's honest.

## Where
- Worktree `C:\Users\DavidEngelhart\repos\termpolis-agt`. Run `git fetch origin`, then `git switch -c t24/t4k origin/main` (63f55ba7).
- Commit there. Do not push to main.
- For Linux runs, push a hidden ref `refs/batch/t4k` and use `/home/david/repos/termpolis-t4k`, a new clone. Use the `mcp__termpolis__linked_machines` tool: Gemini agent, write=true, waitSec ≤ 50, ONE job at a time (a batch-4 landing agent uses the box too; on the cap refusal, wait). Start runs detached, logging to a file.
- GitHub soak: the existing "E2E soak" workflow (workflow_dispatch), on the full sha of your hidden ref.

## Rules
Same as visflake-brief.md in this folder: commit format and staging, no npm install or npx, vitest environment, 100% Lumopolis coverage, async main, ES2020 renderer, no subagents, and the EDR rules (no process listing on either machine, no credential words on command lines).

## Report
Write `t4k-report.md` next to this brief, with the cause, evidence, the fix, and Linux plus soak results. Return only: status, the cause in one line, and commits.
