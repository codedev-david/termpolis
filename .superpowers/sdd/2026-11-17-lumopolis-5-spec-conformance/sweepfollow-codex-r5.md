# Codex round 5 (81ce6c3e, job d07a14d72cfc13ab-bee3bf780c32) — HOLD
Probes: /tmp/sf5/tests/probe/sweep.test.ts on david-linux (11 pass / 3 fail). Regression run 2369 pass / 17 fail (all 17 also fail at 765edbe5, git EPERM env).
1. MAJOR — projectKey collision remains: `group\repo` and `group/repo` same key; querying first root returns second root's symbol (codeGraph.ts:491, projectKey.ts:31). Ruling documents it.
2. minor — a newer FAILED listing returns before recording its generation (codeIngest.ts:209): hold A, fail B, release A -> A publishes stale `unreadable` notes.
3. TOCTOU residuals acceptable (trusted local FS, no concurrent hostile writer). folderSafety.ts:165.
4. closed. 5. closed.
6. minor — watcher EBUSY leaves retry queued when build's own read then returns ENOENT; second read can publish a symbol (codeGraph.ts:693). Clear retry on definitive deletion.
7. minor — deadline uses Date.now(); backward clock step starts a second wave (codeGraph.ts:606). Use monotonic. Two successive sweeps leave 16 underlying reads outstanding (limit only per sweep).
8. MAJOR residual — worldHost uses lexical isCloneRoot to pick readers (worldHost.ts:1003, :1269): an alias to a clone = clone in sweep source but plain reader in worldHost. Hold on this.
Unverified: native Windows junctions, adversarial swaps.
