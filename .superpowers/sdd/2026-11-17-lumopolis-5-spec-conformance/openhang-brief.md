# OPENHANG brief (lead, 2026-11-30): a Lumopolis load that never finishes

## What happened (OF-3 in open-flakes.md)
- e2e/world-platform.spec.ts:254 test 1, macOS, PR #55 Tests 46389693860 attempt 1, job 141750110166 (FLAKES eb08a2fc).
- The pane stayed on "Opening Lumopolis…" (WorldPaneBoundary's Suspense fallback, WorldPaneOpening) for 60 s, on the try and the retry.
- The same src and e2e passed at e688d102 (run 46380922381), and every other world spec in that job loaded the same out/.
- No console output, page error or network record was captured. The retry's video shows the fallback throughout and never "Lumopolis couldn't open", so the import was pending, not rejected. The renderer stayed live.
- Nothing in components/World suspends besides the lazy WorldView (no inner lazy, use() or top-level await), so the pending promise is `loadWorldView` in App.tsx:19.
- WorldPaneBoundary handles a REJECTED import (error, Try again, Close) but not a HUNG one: the fallback has only Close, forever.

## Must do
1. **Product: a hung load is never a dead end.**
   - After a bounded wait (propose the number, about 10 s, with a reason), the opening pane says the load is slow and offers Try again and Close. The copy is for my sign-off: send it before the push.
   - Try again must make a REAL fresh attempt. A second `import()` of the same specifier can return the same pending module record, so prove what the retry does. Unit test: the first load never settles, Try again, the second load resolves, and the world mounts. If a fresh attempt can't be made from the renderer, report the options before building one.
   - A later settle of the abandoned first load must not double-mount, flash or throw.
   - Focus and accessibility match the existing failure state (heading focus, aria-live).
2. **Evidence for next time.** When the wait passes the threshold, write one app-log line: elapsed ms, the chunk's performance resource entry (if any), and document.readyState. The e2e world specs capture renderer console and page errors from launch and attach them on failure, for every test, not only test 10.
3. **Root cause, best effort.** With the logging in, run the world-platform spec as a soak on macOS (e2e-soak.yml, ubuntu-24.04 for Linux), 60 copies. If it reproduces, report the evidence before any further change. If it doesn't, say so: the product fix still lands.

## Rules
- Work in your own worktree off origin/main on batch/openhang. Never npm install on this laptop: junction node_modules to the main checkout's, as the other packages do, and `cmd /c rmdir` the junction before removing a worktree, never `git worktree remove --force`.
- All test runs go to GitHub Actions: unit-run.yml (task vitest or static, mutants) and e2e-soak.yml. Nothing heavy runs on the laptop.
- Red test first for each behaviour, with run ids. Every new or changed test is seen green on at least one OS before any mutant batch or proof that depends on it.
- The cause report goes to the lead before each new head's runs. Cancel superseded runs.
- Monitored laptop: no process, network or credential-store enumeration, and no credential-signature words on command lines.
- Files that other batches change: App.tsx (FLAKES, HOLD-C) and worldPane.tsx (LOOK-B, LOOK-C). Keep your edits to them minimal, and rebase at land time.

## Then
Mutants on the timer, the retry and the late-settle guard (an equivalence argument for each survivor); changed-line coverage 100% at the final sha; static; the suite on all OSes; the world e2e soaks on 3 OSes (120 each); a CI-1 draft PR, closed after its run; a report under 300 words.
