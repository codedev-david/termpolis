# Codex review round 4 of sweepfollow 765edbe5 (job d07a14d72cfc13ab-20f81ce88589) — another round
Originals 1-4 fixed (1 only for non-empty listing).
- MEDIUM codeGraph.ts:489 / projectKey.ts:59 — coalescing shares result across distinct roots that normalize to same key (POSIX `group/repo` vs `group\repo`); pending one-file root got two-file root's result. Key collision pre-existing; sharing new.
- MEDIUM codeIngest.ts:203 / index.ts:2982 — timed-out listing released late overwrites newer watcher metadata (nested-repo list) though graph keeps newer symbols.
- MEDIUM world/folderSafety.ts:135 — resolve+check then open by name: TOCTOU window.
- MEDIUM codeIngest.ts:201,:209 / world/rootIgnore.ts:89 — confined discovery hands nested-repo fallback an unconfined .gitignore reader (readRootIgnore follows links).
- LOW codeGraph.ts:549 — empty-listing guard returns before reconciling watcher edits; deleted last file's symbol retained.
Vitest 793 pass / 3 fail (2 git EPERM env, 1 needs .git in archive). Probes 60/60.
