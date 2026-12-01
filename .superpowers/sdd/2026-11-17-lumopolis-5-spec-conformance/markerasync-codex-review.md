# MARKERASYNC Codex Round 1 (job d07a14d72cfc13ab-940ec9d4a6b2, 57ed1cf0) — LAND AFTER FIXES
Probes /tmp/mk1/tests/probe/recheck.test.ts (7, all reproduce).
- Medium mnemeLessonRecheck.ts:223 — persistent EACCES/EPERM on access+write: every full pass rescans the store; markDone write failure swallowed so callers can't tell work done from marker persisted.
- Medium mnemeLessonRecheck.ts:194 (predates) — write creates the marker then fails ENOSPC -> partial file accepted next launch as done. Atomic temp+rename.
- Medium tests/electron/mainThreadHotPaths.test.ts:426 — an in-flight scheduled pass returning more:true can arm a drain after stopIndexer(); the drain can enter a window or make a manual tick return busy; second tick checks only `error`, so a paused tick passes. Suppress scheduling, assert both ticks ran.
- Notes: production ticks serialized; direct overlapping rechecks can both scan after one shared missing lookup; a late rejection leaves a successful mark cached but the original waiter gets false. Full hot-path suite on Linux: 2 failures outside the new case (spawnSync EPERM sandbox; the watcher case counted one writeFileSync).

## Round 2 (Codex, job d07a14d72cfc13ab-2895daa0a0f3, e2788879) — LAND AFTER FIXES
M2-1 and M2-2's ordinary paths fixed; owed writes coalesce; marker+quiesce suites 94/94; the watcher case passes (M2-4 finally works).
- Medium mainThreadHotPaths.test.ts:223 — the control's piped execFileSync raises EPERM in the Linux sandbox (17 pass/1 skip/1 fail); with stdio:'ignore' 18 pass/1 skip.
- Low mnemeLessonRecheck.ts:209 — a crash before rename or a failed cleanup strands a temp; repeated rename+unlink failures leave one per retry; the temp is opened without exclusive create (could overwrite/follow a symlink on collision). Windows rename replaces; a refused rename preserves the destination. Probe /tmp/mk2/tests/probe/followup.test.ts.
- Low _indexerQuiesce.ts:10 — a 1 ms drain can start before the next 25 ms poll (app delay is 3 s, so fine today); throws after 2,400 polls.
