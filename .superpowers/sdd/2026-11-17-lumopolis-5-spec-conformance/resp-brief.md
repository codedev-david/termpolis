# RESP: world-responsive fails on main (63f55ba7, Tests run 45438830332)

This replaces t4k-brief.md, which is folded in here. Main is red. The release bar is zero failing and zero flaky tests on 3 OSes. Find the ROOT CAUSE of each failure below and fix it. Do not raise timeouts, add retries or shrink what a test checks, unless the evidence shows the check itself is wrong.

## Failures
1. **t3, `e2e/world-responsive.spec.ts:1078`** (the memory-locked / no-notes note). It FAILED on e2e-windows (5), job 138606093773, on both the try and the retry.
   - At :1130 the expected text was "No saved notes matched this question, so this answer comes from the code alone." It received "Answered without project memory (it took too long to load)."
   - So the Ask's memory primer (askPrimer) ran past its time budget on the runner.
   - This bears directly on release requirement R1 (answers use memory). If a user on a slow or busy machine gets answers without memory because the memory load is slow, that is a product bug. Find out why it is slow there, for example:
     - an embedder cold start;
     - the memory process starting late;
     - CPU starvation from the 3D map drawn in software;
     - a budget that starts counting before the memory process is up.
   - Fix it in the product, with unit tests. For instance, make sure the store has started or warmed up by the time an Ask can be sent, or make the budget count only the search itself. Explain what a user would see before and after.
   - On e2e-full (5) (Linux), job 138606093480, the same test was FLAKY. Its retry failed at the canvas toBeVisible (`[data-testid="world-canvas-host"] canvas`). Read the first try's error as well.
2. **t4, `:1151`** ("a folder past the map's cap…").
   - It FAILED on e2e-full (5) (Linux CI): the `[data-testid="world-notice"]` with "Still reading the files" was never visible within 300 s.
   - On david-linux it failed differently, at 5120x2880. See T4K in t4k-brief.md and batch3-report.md.
   - Batch 3 merged WP4a (group.ts frontDoor typed arrays and an `inner` array, compile.ts) with main's code. Check whether the merge changed when the cap notice shows, or whether the compile now finishes before the notice can show. Compare with WP4a's own tip b0ba1a40, where this test was written. If the batch-3 merge is the cause, fix the product.
   - Then make the 5K software-render step on david-linux pass honestly: see the questions in t4k-brief.md.

## Context
- VISFLAKE (branch t23/visflake in termpolis-shell) is still in progress. It carries the ASKFLAKE pair plus a software-render pacing fix (72158799) and a time-based camera glide (750bf9f8), which together cut the CPU starvation drawn in software. If starvation is part of your cause, test on top of those commits:
  - cherry-pick them onto a throwaway branch and soak it;
  - say what they fix and what is left;
  - do not commit them on your branch, because they land through batch 4/5.
- Batch 4 (refs/batch/b4 = 2740c6a7: ASKFLAKE, WP7, LINK) is waiting on its Linux run. Don't touch it.

## Where
- Worktree `C:\Users\DavidEngelhart\repos\termpolis-agt`. Run `git fetch origin`, then `git switch -c t24/resp origin/main` (63f55ba7).
- Commit there. Do not push to main.
- Hidden refs `refs/batch/resp*` are allowed for soaks. Use the "E2E soak" workflow (workflow_dispatch, ref main, the full sha) and the `gh run view --log` / `gh run download` artifacts of run 45438830332.
- david-linux: `mcp__termpolis__linked_machines` (Gemini agent, write=true, waitSec ≤ 50, ONE job at a time; it drops offline often, so retry every 5-10 min). Use a new clone, `/home/david/repos/termpolis-resp`.

## Rules
Same as the Rules section of visflake-brief.md in this folder: commit format and staging, no npm install or npx, the vitest environment, 100% Lumopolis coverage, async main, an ES2020 renderer, no subagents, and the EDR rules. New user-facing wording needs David's sign-off: if you must change a sentence the user sees, keep the old one and list the proposed one in the report.

## Report
Write `resp-report.md` next to this brief: for each failure, the cause, the evidence, the fix, and soak results on Windows and Linux (first tries and retries). Return only: status, one line of cause per failure, and commits.
