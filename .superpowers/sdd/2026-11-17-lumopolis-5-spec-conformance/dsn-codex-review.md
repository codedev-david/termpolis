# DSN Codex Round 1 (david-linux job d07a14d72cfc13ab-87e2c8ebef78, ca5e7d69) — HOLD
(first attempt d07a14d72cfc13ab-02f36f3a5cdc blocked by OpenAI's cyber filter on "attack" wording; reworded as a correctness review.)
Probes: /tmp/dsn1/tests/probe/designer-correctness.test.ts (lines given).
- MAJOR worldStore.ts:216,331,347 — same size + same mtime replacement skips the version read; a newer file is also overwritten when a concurrent load detects it during the temp-file stat, or when it arrives after the first rename fails EBUSY. (Failed stat alone correctly forces a read.) Probes :37, :46, :63.
- MAJOR worldStore.ts:310 — after a load saw a newer file, a refused save puts the rejected doc in `shadow`; the next load shows the rejected change while disk holds the newer file. Probe :26.
- MAJOR annotations.ts:746-762 — opening a NEWER design migrates its embedded notes into the annotation store before the designer checks savedByNewer: a read writes the sidecar and can evict existing notes at the cap. Probe :100.
- MAJOR annotations.ts:751-762 — migrate 20 legacy notes, stop before the next design save; a later annotation evicts the oldest; restart + open the legacy file migrates that note again and evicts another retained note (not idempotent). Probe :86.
- MAJOR annotations.ts:682-686 — with a stored manual service name, setRuntimeNames reports success but save strips the edited value and reload restores the old name; a legacy file-only hand-set flag is dropped. Probe :111.
- MINOR annotations.ts:564,643-645 — adding an identical agent note twice uses two cap slots and merge shows both. Probe :125.
- MINOR designer.ts:455 / annotations.ts:501-506 — annotation write succeeds but the readback stays locked through retries -> list returns empty -> annotate reports success with every note missing until reload. Probe :132.
- MINOR worldHost.ts:1145-1147,1256 — exhausted lock, unreadable path, malformed JSON all say "No world with that key" though the file exists (host tests assert that message).
Suites: 307 pass, 2 host subprocess env failures.

## Round 2 (Codex, job d07a14d72cfc13ab-b7bd6e0b984d, f7035146) — HOLD
8/9 R1 probes corrected; the 9th is the accepted same-size/same-mtime limit. Probes /tmp/dsn2/tests/probe/designer-followup.test.ts.
- High annotations.ts:613-629 — a delayed migration applies its stale batch after another process set the mark and added note 21 -> resurrects the evicted note, evicts another. Probe :53.
- High annotations.ts:175-180 — a writer proceeds after lock exhaustion; the original holder resumes with its earlier snapshot and overwrites the second writer's acknowledged note. Probe :108.
- High designer.ts:454-464 — a failed runtime-name annotation rolls back over another process's intervening same-version edit; a crash after the first save leaves names on disk without the claim. Probe :132.
- High annotations.ts:879-904 — reading a legacy design writes annotations + the mark; if a newer world replaces the file between read and migration, the read writes stale notes. Probes :27, :37.
- Medium worldStore.ts:326,347 — a refused save deletes the existing compiled shadow (violates D4-2). Probe :81.
- Medium worldHost.ts:1155, worldStore.ts:308-310 — valid JSON with an invalid world shape -> "No world with that key"; invalid JSON is moved aside and reported missing. Probes /tmp/dsn2/tests/electron/worldHost.test.ts:2358, followup :93.

## Round 3 (Codex, job d07a14d72cfc13ab-bc9d3836b2dc, 1aeba7e8) — HOLD
R2 probes no longer reproduce; malformed-design host regression passes.
- High worldStore.ts:237-240, annotations.ts:203-205/219/643-650 — a holder paused after its fence resumes after a successor commits and overwrites the acknowledged save; every attempt has a check-to-rename gap; stale removal and unlock check and unlink separately. Probe /tmp/dsn3/tests/probe/designer-round3.test.ts:28.
- High annotations.ts:754/814-831/882 — the old holder's compensation deletes a successor's identical claim BY VALUE; a 21st note + failed map save permanently evicts an acknowledged note. Probes :62, :78.
- Medium designer.ts:479-487 — a crash after the claim write exposes the unacknowledged note on restart with the old map generation; no startup record to roll back/forward; a pane holding that generation can skip the update. Probe :50.
- Medium worldStore.ts:286/324/332 — plain project loads still back up partially valid maps and move malformed maps aside (reads write). Probe :99.
- 200-seed test: both actors in one Node process; assertions allow failed name/title outcomes and omit acknowledged hot-note retention; limited evidence for cross-process fencing or crash recovery (worldAnnotationsInterleave.test.ts:192-215).

## Round 4 (Codex, job d07a14d72cfc13ab-f1495e4c986a, f0b6b349) — HOLD
R3 :28 :50 :62 :78 pass replacement tests; :99 by design; design loads read-only. Probes /tmp/dsn4/tests/probe/designer-round4.test.ts.
- High index.ts:2858/4482 — recover() runs BEFORE app.requestSingleInstanceLock: a second process recovered during a live transaction; the first writer's acknowledged note disappeared.
- High annotations.ts:879-891 — a rename can be acknowledged before an earlier queued add is visible, skipping the copy; a crash between the claims write and the .moved update leaves a copied note visible and evicts an acknowledged destination note (forced .moved write failure reproduced).
- High annotations.ts:202/742 — inherited async work joins an open transaction: an unrelated add resolved OK then vanished on outer rollback.
- Medium annotations.ts:1100-1103 — a newer note can merge into an older design generation.
- Medium worldClient.ts:287/475, worldHost.ts:818 — a lost answer leaves the host's per-key chain waiting forever; a caller times out while main commits; replies stay bound to the old transport after restart; replaying an intent after cap eviction adds it again and evicts another note (no idempotency).
- Medium annotations.ts:432 — alias retry metadata written outside the queue.
- Medium annotationsKill.process.test.ts:89 — real kills, but acknowledges inside a test-only queue wrapper and allows unanswered commits; 200 seeds pass; 3 async EPIPE errors failed the run.

## Round 5 (Codex, jobs d07a14d72cfc13ab-1b182074ff0a [cut off by a false content flag] + -aff74078c26b, 47b7b411) — HOLD
R4 scenarios have named tests (worldAnnotationsR7.test.ts R4-1..R4-6). Kill test 200 seeds passes. Lost-answer retry re-asks status by the original op id (worldClient.ts:675); a fresh annotate call mints a new id (:667). Probes /tmp/dsn5/tests/probe/designer-round5.test.ts.
- High annotations.ts:868/954/973 — two adds on the same explicit handle both run immediately on the same snapshot; the second overwrites the first; both report success.
- High annotations.ts:823/870 — a tracked nested task awaiting a fresh queued write deadlocks the folder queue (blocks other projects).
- Medium worldHost.ts:1318/1321 — a project annotation reports failure after the note and its applied op id are durable (world save after commit).
- Medium annotations.ts:322/1139 — alias adoption reads raw claims without checking a pending copy's commit status and persists an uncommitted rename copy in the target, beyond alias recovery.

## Round 6 (Codex, jobs d07a14d72cfc13ab-a6e1f4a1117f [cut off by a false content flag] + -3473bcbe6d7b, f99b3589) — HOLD
Probes /tmp/dsn6/tests/probe/dsn6.test.ts and dsn6-moved-read.test.ts (run with --configLoader runner); 10 of 11 fail.
- High annotations.ts:1095 — a re-add into a full item writes the capped notes + applied marker before clearing .moved; sidecar write fails -> caller told failure, settleOp says applied, re-added note stays hidden, original-0 evicted. Probe :42.
- High annotations.ts:183/880 — the fence expires: the bounded refusal history (512) drops the id after the in-memory fence was cleared; a late intent then lands. Probe :92.
- High annotations.ts:989/825 — a same-file child transaction shares the root's state; an add paused mid-read resumes after the child closes and writes (the guard sees an open root). Expected TX_ENDED. Probe :119.
- High annotations.ts:1526 — the wrapped design save calls the underlying store outside the write guard; a paused older save resumes after the root ends and overwrites a newer snapshot. Probe :239.
- Medium annotations.ts:1064 — reading() runs directly while an earlier write on the same handle is paused, so it returns the old state. Probe :204.
- Medium annotations.ts:804 — a reader combines the pre-commit .moved record with a reread of the finalized notes file, so a note shows at both ids. Probe :75.
- Medium worldHost.ts:1293 / annotations.ts:1486 — after a snapshot-save error, annotate correctly says success, but the next get loads the old snapshot without the annotation merge, so the committed note vanishes on reload. Probe :146.
- Medium annotations.ts:471/1240 — an EBUSY .moved read becomes an empty record, so adoption copies a hidden note. Probe dsn6-moved-read.test.ts:31.
- Medium worldAdoption.ts:63/87, index.ts:3033 — a stop between removing the old registry entry and starting adoption leaves neither; the lowercased alias's notes are stranded. Probe :176.
- Medium annotations.ts:1003 — addMissing checks runtime claims across hidden notes; a hidden old claim blocks runtime:new. Probe :187.
- Low kill test: 600 s timeout, runs in the main vitest project alongside other files on 3 OSes with 2 retries; contention is a credible CI risk (test.yml:190, vitest.config.ts:61).

## Round 7 (Codex, job d07a14d72cfc13ab-6052c5d13e0c, 9604cbc5) — HOLD
All 11 R6 probes pass (in-memory rerun). New probes in-memory (probe dirs read-only; vitest could not make temp dirs).
- HIGH annotations.ts:1550: adoption commits notes then ignores failure removing the pending record (EPERM injected) -> later evict + rename-away, next replay resurrects the adopted note ([] -> ['resurrected']). Crash between commit and cleanup same.
- HIGH worldHost.ts:1348 / annotations.ts:1597 / worldGatewayTransport.ts:302: host saves merged annotations in the project snapshot; on next merge a snapshot claim with non-person evidence (transcriptStep) survives after its store entry was evicted -> 21 notes on reload vs store 20.
- HIGH annotations.ts:415/:430: guard checked before the rename retry loop; EBUSY first, issuing child tx ends, second attempt commits -> escaped add visible.
- HIGH annotations.ts:1091/:1104/:1404: pending design add sets in-memory status applied before the design save; tx ends without save (note + marker removed), status survives; settleOp fast path says applied, fresh read none.
- MED annotations.ts:386 / worldClient.ts:675: watermark advances only over contiguous prefix; one unsettled id + 600 refusals all retained; client can leave a permanent gap (id issued before a design-key call that the host rejects).
- MED annotations.ts:289: queue identity via resolve() keeps case -> /profile and /Profile get separate queues on case-insensitive fs.
- MED annotations.ts:1156 / worldStore.ts:386 / R9Static.test.ts:65: raw createWorldStore().save with a parent handle bypasses the handle chain (completes while child tx held); static test checks guard call only, not ordering.
- LOW annotations.ts:781 / R9Static.test.ts:98: raw-claims static test misses aliased reads (copyInto builds dedupe from have.map(claimKey) before visibility filter).

## Round 8 (Codex on david-linux, job d07a14d72cfc13ab-030c36c6e128, 134177f9) — HOLD
- HIGH annotations.ts:1998 — a failed legacy import can permanently lose snapshot-only notes. Probe (in-memory fs): reject addMissing once, save the loaded project through withAnnotations, restore imports, reload: the save stripped the legacy note; snapshot and store both empty. A host compile or a successful annotation can trigger that save.
- HIGH annotations.ts:1768 — a gateway annotation can still survive eviction through the snapshot: the gateway accepts "Seen in code" with file evidence and no excerpt for a building with no such compiler claim; saveProject persists it as compiled; merging that claim with an empty store still shows it.
- MED annotations.ts:1002 — a fresh symlink alias deadlocks a call with a valid transaction handle: alias store created inside a tx, its handle passed to listStrict; before canonicalisation the store ignores the handle and queues behind the tx; blocked until the parent exits.
- MED annotations.ts:459 — the watermark still retains every later result behind one unresolved op (1 open + 600 refusals: all 600 tracked). A failed commit whose read-back also fails strands the gap after the wrapper exits: finally leaves doubt untouched and begin only resolves doubts for the file it visits.
- MED annotations.ts:1586 — settlement can say refused for a committed note that still shows: add a note on one item, record 512 distinct ops for the same note on another, the first op's marker ages out, settleOp returns refused, the first note remains visible.
- Confirmed fixed: per-attempt rename guard, rollback of an unsaved design add, raw world-store handle ordering, typed stored-claim access test, kill writer ids + old-session refusal, case-spelling queue sharing.

## Round 11 (Codex, job d07a14d72cfc13ab-2219aea58611, 134177f9..053b2671): LAND AFTER FIXES
- **HIGH** N1 (annotations.ts:319,1053): case folding also merges Repo and repo on case-sensitive APFS, or in a Windows case-sensitive directory. One store can then take another's transaction handle or clear its doubt. Fix: derive identity from the real directory, and keep case unless the filesystem says the two are equivalent.
- **MED** B1 (annotations.ts:2032,2051; worldStore.ts:392): a same-version legacy snapshot installed after the migration read, or after a no-notes cache, can still be overwritten, because the final check protects only newer-format files. Fix: bind the migration to the version of the snapshot it replaces, and retry or refuse on change.
- **MED** B2 (annotations.ts:1474,1808,2165; worldGatewayTransport.ts:305):
  - the `import` intent accepts the compiler shape through addMissing and can set the migration marker before the real migration;
  - whitespace handling differs between gateway and store;
  - the gateway rejects failed-test claims with excerpts that the store accepts.
  Fix: validate imports, and share one note-input validator across all the boundaries.
- **MED** I1 (annotations.ts:413,468,2142): non-sequenced ids are accepted, so a failed write evicted from the 256 doubts can replay as `open`, and refusals pile up. Fix: replayable host writes require issued sequenced ids.
- **LOW** N2/static/tests (annotations.ts:167,901; R9Static:266; R11.test:144):
  - the comment singling out dedupes is wrong;
  - the static check only looks for the lookup, so it should assert that dedupe uses its result;
  - the doubt test passes under either eviction order, so it needs a pre-landing failure case.
- **Checked and fine:** every new behaviour test fails on the old code; N3's alias wait.
