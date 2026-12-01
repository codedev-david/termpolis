# Handoff — before installing 1.63.1 (2026-11-24, ~21:00 EST)

Resume: `cd ~/repos/termpolis && claude --continue`. Then read this file, then the tail of `progress.md` (same folder).
All background agents die on restart. GitHub runs keep going. Every worktree head is pushed (verified 21:00): nothing is held only in local memory.

## State of main
- origin/main = **0fce00f8** (MACSWARM landed: 28d88a03..0fce00f8, reviewed clean).
- Tests on main 0fce00f8 (45521376035) is RED, only in RESP's area: world-responsive :1151 and :1078, mac world-platform t9, and world-scenarios :536. Ruling logged: not a MACSWARM regression. Main goes green once RESP lands.

## Open tasks, each with its pushed head and next step

| Task | Worktree / ref | Head | State | Next step |
|---|---|---|---|---|
| **PRIMERRACE** (main) | termpolis-primerrace → refs/batch/primerrace | 5408d483 | Review: fix round 1 approved (`primerrace-fix1-review.md`) | Read the soaks (below). If green: `git merge-base --is-ancestor origin/main 5408d483`. It is NOT an ancestor (based on 28d88a03), so rebase onto origin/main, run the targeted vitest, and push to main. Then delete the ref. |
| **PRIMERRACE** (hotfix) | termpolis-primerrace-hotfix → refs/batch/primerrace-hotfix | 3c045104 | Same fixes, on v1.63.1 | Decide on 1.63.2: the bug only bites PowerShell on mac or linux. Cost of waiting: those users keep the stray pointer until 1.64. |
| **WSMAC** (sidebar ✕) | termpolis-wsmac → refs/batch/wsmac | 11d819d7 | DONE_WITH_CONCERNS. A real product bug: on short windows the terminal list shrinks to 0 px. workspaces.spec 13/13 ×3 on all 3 OSes. | Read the whole-suite soaks (below), then build the review package (base = merge-base with origin/main), dispatch the task reviewer, and land. Report: `wsmac-report.md`. |
| **RESP** | termpolis-agt → refs/batch/resp | 1f2e6cb6 (WIP t9, rebased on 0fce00f8, NOT soaked) | Fixes: ease check 7ed73444; :1078/:1151 618ed61b + a7e310ea; :536 c756ea25; t9 WIP = cache the WebGL probe context + draw the first software frame one frame late | Follow the "Resume here" section of `resp-report.md`: coverage + tsc + renderer suite on 1f2e6cb6, then soak on Linux, Windows and macOS (copies [1,2], whole world set, 0 retries on mac), then review, then land, **then dispatch WP-LOOK (Holotable + perf bar)**. |

## GitHub runs still in flight at handoff
- PRIMERRACE fix1 soaks: mac main 45527926488, mac hotfix 45527896606, win main 45527929452.
- WSMAC whole suite: mac 45526682374, win 45526686684, ubuntu 45526692939.
- RESP probe 9c (mac): 45527259876.
- Check them all: `for r in 45527926488 45527896606 45527929452 45526682374 45526686684 45526692939 45527259876; do echo $r $(gh run view $r --json status,conclusion -q '.status+" "+.conclusion'); done`

## david-linux (checked 20:55 EST via linked_machines / codex)
- Nothing running: no file under ~ or ~/repos (maxdepth 3) was modified in the last 10 min. Every run has finished:
  - b4-run.log ends `DONE`;
  - lumo, lumo2 and lumo3 have their -done markers.
- The results of those runs are already recorded in progress.md (batches 3 and 4 landed). The logs stay on the box at `~/*.log`. The box is not restarting, so nothing is lost there.
- Its checkouts hold only scratch: detached heads with 1 to 5 tracked edits, plus old single local commits, and the WP-SHELL patch, which has already landed. None of it is needed.
- **Claude on david-linux: "OAuth session expired"**. It needs David to sign in again there. Codex works.

## Parked, and David's sign-off list (unchanged)
- PRIMERRACE M-2..M-5:
  - the 15 s wait is longer than the 8 s overlay;
  - **the DOCUMENTATION.md:940 wording needs David**;
  - two-line prompts still get the paste;
  - aiProfiles and PastAISessions still type on a timer.
- Also parked: the nit about a same-id remove and re-add in one store update.
- MACSWARM Minors: clipboard-paste:216 Ctrl+Shift+Q is unexplained, and the comments and test names still say "Ctrl".
- The rest of the queue is in the summary: port the 1.63.1 fixes to main, ACCTLAUNCH, WP-SRC, ASK, DSN, WP4b to WP4d, WP6, A11Y, integration holder, PRC2, GESTURE and TALK (go/no-go 12-15), the filmed run, and the final Opus review by 12-26. Release 2027-01-01.
