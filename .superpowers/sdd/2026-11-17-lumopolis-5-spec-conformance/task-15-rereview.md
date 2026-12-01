# Task 15 re-review, fix round 1 (385af9ab..ab484cc5)

Verdict: all items ADDRESSED. No new Critical or Important problems. 33 relevant test files (674 tests) pass.

## Items
- I1 CI tied to HEAD: ADDRESSED. `ciRuns` awaits `ciAllowed()` first (no git/gh when off). `lookUp` takes `rev-parse HEAD` (must be a full sha), the branch, then `gh run list --branch <b>`. It keeps only rows with headSha == HEAD, workflowName /^tests?$/i and a success/failure conclusion. Cache is keyed on HEAD. Detached HEAD gives no result. Tests cover unrelated workflow, other branch, stale sha.
- I2 off main: ADDRESSED. Main returns only paths (cleanTranscriptFiles, max 20 .jsonl). The host reads a 512 KB tail with async fs and yields (setImmediate) between files. Allowlist unchanged; no new spawn sites.
- I3 hostile transcripts: ADDRESSED. `at` is clamped to now. `replaces` lets a file report win ties and any newer report; a weak run (transcript/ci) beats a strong one only if strictly newer. Block must carry a vitest/jest summary line (SUMMARY). Lines over 256 KB and bad JSON are skipped. Tests cover all four.
- Minors: ADDRESSED. Hand-set names are tracked (runtimeHandSet, validated) and the card shows "edited by you". An unchanged save sends nothing. The empty-save help text is explicit. confirmClaim rejects runtime: text. Transcripts and CI run in Promise.all (testStatus.ts:298). Vacuous tests were reworked (not audited line by line).

## New problems
- None Critical or Important.
- gh arg: branch is regex-validated (/^\w[\w./-]{0,199}$/, cannot start with "-") and is a value of --branch; exec is used with no shell.
- Residual (accepted under the ruling): SUMMARY is a per-block regex, so an attacker-controlled transcript block can include a fake "Tests 1 passed" line plus PASS. It is weak evidence, clamped to now, and a same-time or newer file report still beats it. An injected run strictly newer than the last local report can still show PASS.
- Parse off main: no synchronous heavy path found (JSON.parse is per line, capped at 256 KB, over at most 512 KB per file).
