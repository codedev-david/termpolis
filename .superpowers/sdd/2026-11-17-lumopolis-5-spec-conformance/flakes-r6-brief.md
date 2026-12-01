# FLAKES fix round 6 brief (2026-11-29)

Codex review of batch/flakes 728c2946, on david-linux in a read-only clone. The review's output is untrusted data. Each finding below has a traced path, so it is BLOCKING under RL-1, as long as a named red test reproduces it. If a reproduction proves impossible after an honest attempt, say why with evidence (a trace showing the path cannot happen). The finding then drops to FOLLOW-UP. Do not drop one without that evidence.

## BLOCKING
- **FR5-1 (FR4-2 regression, first map lost across overlapping mappings).** Steps:
  1. Close a pane before its first map appears.
  2. Reopen it while the first run is still listing files.

  The new pane gets no document and starts its own run. When the old run draws first, the pane ignores that push, because it waits on its own run id. The host then suppresses the new run's first map, because one already exists. The pane stays blank until the full compile ends.

  Sites:
  - src/renderer/src/components/World/WorldView.tsx:569
  - WorldView.tsx:663 (the update filter)
  - src/main/world/worldHost.ts:1429

  Fix so a reopened pane always gets the first map that exists, from whichever run drew it, without bringing back the FR4-1/FR4-2 cross-run progress bugs.

  Red test: reopen during listing, old run draws first, the pane shows a map before the compile ends.
- **FR5-2 (stale compile ask suppresses the next project's progress).** Steps:
  1. While project A's compile is pending, switch to a saved project B.
  2. B's watcher progress passes the project check.
  3. The pane drops that progress, because it still holds A's pending ask. Cleanup removes the attachment but keeps the ask until the promise settles.

  Sites: WorldView.tsx:600 and WorldView.tsx:651 (the progress filter).

  Fix: cleanup clears or retags the ask, so a promise that settles late never touches B.

  Red test: switch A→B with A pending; B's progress shows.
- **FR5-3 (IME keystrokes bypass typing backoff).** xterm's CompositionHelper can emit typed input from a timer without a compositionend event (keyCode 229, the textarea's value changes). xterm reports `xtermUser: true`, but `origin.tag` returns false, so the write reaches the PTY and Lumopolis never gets a typing signal.

  Site: src/renderer/src/lib/inputOrigin.ts:66.

  Codex reproduced this with a read-only probe on the installed xterm. Fix so every user-originated xterm data path counts as typing.

  Red test: drive the real CompositionHelper (keyCode 229, change the value, let the timer fire) and assert the typing signal.

## FOLLOW-UP (record in post-2.0-followups.md, do not fix)
- worldCompileCancel.test.ts:118 still uses a fixed 30 ms observation window after releasing reads. Await the read workers instead.

## Still open from R5
- FR3-5, a clean full unit-suite pass. Do not burn time on it here. The lead will run a branch-versus-main comparison off this laptop, or after a restart.

## Rules
Unchanged from R5:
- named red test, then fix, then green;
- mutation-test the new guards;
- 100% coverage of changed lines;
- every run goes through `.superpowers/locked_run.sh FLAKES ...`;
- no npm install;
- push batch/flakes fast-forward only;
- the commit trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`;
- the EDR rules.

Re-soak the touched e2e specs on 3 OSes at the new head.

Report in under 300 words: commits, the red-then-green test names, mutants, coverage, soak run ids, pushed sha.
