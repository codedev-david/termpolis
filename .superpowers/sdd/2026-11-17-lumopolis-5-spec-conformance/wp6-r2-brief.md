# WP6 fix round 2 brief (2026-11-29)

Package WP6, "Small worlds and odd shapes" (edge-matrix.md:364 rows P02 P06 P19 P21 F09 R22 D01 D05 D09).
Worktree `C:\Users\DavidEngelhart\repos\termpolis-wp6`, branch `t96/wp6`, pushed as `origin/batch/wp6` = 0f48c4e8 (3 commits on main 4ce12a1e).
Soaks of round 1: ubuntu and windows green, macos pending (run 46304788008).

## Rules (signoff-decisions.md "REVIEW-LOOP + PACING ruling")
- Every BLOCKING finding gets a NAMED red test first (show it failing), then the fix, then green.
- 100% coverage of changed lines; mutation-test the new guards (plant the revert, show a test fails).
- Every test run goes through the shared lock: `bash C:/Users/DavidEngelhart/repos/termpolis/.superpowers/locked_run.sh WP6 /c/Users/DavidEngelhart/repos/termpolis-wp6 <outfile> <cmd...>`.
- Never npm install / npm ci (node_modules is a junction to the main repo's). Never `git worktree remove --force`.
- Commit style: lowercase `lumopolis:` subject that states the behaviour; end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Push to `batch/wp6` only (fast-forward; never main, never force).
- Monitored corporate laptop: no credential-store reads, process/network enumeration or credential-file reads, and no credential-signature words on command lines.

## BLOCKING (Codex R1, traced code paths)
- W2-1 (F09): the folder walker reads `.gitignore` through an unconfined readFile, so a local folder whose `.gitignore` is a symlink to an outside file applies that file's rules. Sites: src/main/world/fileSnapshot.ts:129, src/main/world/rootIgnore.ts:89. Ignore files must be read through the same confinement as source files, for clones and local folders (and any other ignore/attribute file the walk reads; check them all).
- W2-2 (F09): `confinedReader` folds case on macOS even on case-sensitive volumes (src/main/world/folderSafety.ts:14, :131), so /Volumes/CS/Repo and a sibling /Volumes/CS/repo compare equal and a link into the sibling is read. Compare canonical real paths (fs.realpath.native) without blanket case folding, or detect volume case sensitivity; Windows drive-letter and path case must still compare correctly (realpath.native canonicalises them). Test with injected path functions so it runs on every OS.
- W2-3 (P19/F09 upgrade): a persisted code graph from before WP6 is accepted as is (src/main/codeGraph.ts:201, src/main/index.ts:2957, src/main/world/imports.ts:27). An old graph that omitted an oversized file, or that kept an outside link's part and imports, still builds a world without the note or with the outside part; stage cache 11 sits downstream and cannot repair it. Make a graph built before WP6 rebuild (graph format/version bump or equivalent), with a test that an old graph is rebuilt once, a current one is not, and the rebuild does not block the main thread.

## ASSESS (Codex FOLLOW-UP; decide with evidence)
- W2-4 (P06): a layout of 2 `packages/*` children plus `apps/web` used to give district `d-apps`; it now gives `d-apps-web`, and idMigration.ts:17 skips that plain rename. If anything user-owned is keyed by district id (notes, pins, tour progress, renamed labels, linked design ids), that is data loss on upgrade: BLOCKING, so fix it (migrate the id or keep the old seeding for previously valid majority layouts) with a test. If nothing user-owned is keyed by it, record that, with the evidence, in your report as FOLLOW-UP.

## FOLLOW-UP (record only, do not fix): the cost of a serial realpath per file on a 30k-file sweep; the watcher test passes even with its wrapper removed (tighten it if cheap); P02/D05/D09 tests pin behaviour already on main.

## Report (under 300 words)
Commits (sha + subject), the red-then-green test names per W2 item, the W2-4 verdict with its evidence, mutation results, coverage of changed lines, and the pushed sha.
