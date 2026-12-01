# DSN round 12 brief (lead ruling, 2026-11-29)

Reviews of 134177f9..053b2671: Codex R11 (dsn-codex-review.md) and Opus R12 (dsn-review.md). Both say LAND AFTER FIXES.
Every item below is fixed in this round. Red first for each behaviour, with run ids.

## Must fix
- **D12-1, N1: case folding only where the filesystem folds** (Codex HIGH; Opus nit 5).
  - Don't lowercase. Derive identity from the on-disk path: `fs.realpath.native` of the nearest existing ancestor, with
    the rest of the components kept as given.
  - On a case-sensitive volume (Linux, case-sensitive APFS, a Windows case-sensitive directory), `Repo` and `repo` stay
    two identities.
  - Tests: win32 and darwin aliases converge; on Linux (and on a case-sensitive temp dir where the runner allows one),
    two dirs differing only in case stay distinct and can't take each other's transaction handle or clear each
    other's doubt.
- **D12-2, B1: the migration is bound to the snapshot it replaces** (Codex MED).
  - Record the version or content hash of the legacy snapshot that was read. At save time, if the file on disk is no
    longer that snapshot, including a same-version legacy file installed after the read or after a no-notes cache,
    re-run the migration, or refuse. Never overwrite it.
  - Test: install a same-version legacy snapshot between the migration read and the save.
- **D12-3, B2: one note-input validator at every boundary** (Codex MED; Opus nit 2).
  - `cleanNote` (or one shared validator) at the store, designer, gateway, IPC, `addInto`, and the `import` intent's
    `addMissing`.
  - An import carrying the compiler shape is refused and doesn't set the migration marker.
  - The gateway and the store agree on whitespace and on failed-test claims with excerpts.
  - Unicode lookalikes are out of scope: they don't match the exact classifier, so they can't reproduce the persistence
    bug. Note that in the report.
- **D12-4, I1: replayable host writes need issued sequenced ids** (Codex MED).
  - A non-sequenced id is refused for any write that can replay.
  - Refusals don't pile up: they are bounded, or not tracked.
  - Cap `pendingOps` too (Opus nit 4).
  - Test: a write that fails before landing, evicted from the 256 doubts, never replays as `open`.
- **D12-5: the D10-7 static check is vacuous** (Opus R12-1, IMPORTANT).
  - Use the AST (as D11-3 does) to find `listStrict` and `reading` inside `known(...)`, assert each uses its handle's
    chain, and fail if a body is empty or not found.
  - Mutant: drop `onChain` from `listStrict`; the check must go red.
  - Do the same for the D11-3 check: assert dedupe uses the lookup's result, not just that it is present (Codex LOW).

## Also fix
- A notes import that keeps failing must not silently block every compiled save. Log it, and show a visible notice in
  the designer status. Send the copy to the lead for sign-off. (Opus nit 1)
- The doubt test gets a case where the write fails before landing, so the eviction order matters. (Codex LOW)
- Correct the stale comments: annotations.ts:1801-1806, and the N2 comment that singles out dedupes. (Opus nit 3, Codex LOW)

## Then
Mutants on every new guard (with an equivalence argument for each survivor); suite os=all; Windows coverage with the
json, json-summary and text reporters; static; re-run PR #45 at the new head. Report in under 300 words, including the
copy for sign-off.
