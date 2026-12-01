# Codex round 6 on 4ccefc27 (david-linux, job d07a14d72cfc13ab-4456386c38a7) — HOLD
- MAJOR codeGraph.ts:659: eight reads that hang forever hold the project's eight slots; 20 later builds started no new settle read, and a file whose retry would succeed was skipped until one old read settled (or restart). Each build's wait is bounded by its deadline.
- MINOR codeGraph.ts:691: import-refill + settle read ENOENT leaves imported symbol searchable (same as Opus R5-m1).
- 14 sf5 probes pass (two adjusted to new semantics); generation, stale retry, backward-clock pass. Clone alias + nested refused; non-clone under symlinked parent accepted.
- vitest 613 pass / 6 fail: import repro, 3 git EPERM, real-git needing checkout metadata, captureExec stdout (also fails on 81ce6c3e).

## Ruling (orchestrator, 2026-11-27)
- MAJOR is the designed fail-safe, not a defect to remove: releasing slots held by hung reads brings back the r4 failure (hung reads fill main's 16-thread libuv pool and freeze every fs/crypto/DNS call in main). A project whose files hang keeps its last good symbols; recovery is automatic when a read returns. Both reviewers agree each build is bounded. -> David sign-off item (starvation over thread-pool freeze).
- MINOR + Opus R5-m1 + R5-n2 (log when all 8 slots stuck past a deadline) go to the brain:import follow-up package, which takes the build lock for an import and so removes the R5-m1 setup at its root.
- 4ccefc27 lands once the 3-OS soaks pass.
