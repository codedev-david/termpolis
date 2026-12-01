# FLAKES round 10 brief (lead ruling, 2026-11-30)

Reviews of 3f21bd05..eb08a2fc: Codex R9 (flakes-codex-review.md, "Codex R9 review") and Opus R9 (flakes-review-r9.md). Both say LAND AFTER FIXES.

Every round since R7 has found another worldGet reply that slips past a guard. This round ends that structurally:

**One gate.** Every worldGet reply goes through one function before it can touch pane state. The sources are:
- the opening fetch
- watcher fetches
- failure fetches
- Ask's whenComplete
- held replies released by setBusy(false)
- rejected promises

That function decides from the reply's visit generation, request sequence and owning run. No call site keeps its own guard.

Then an **ordering test** replaces chasing orderings one by one. For a small fixture, it enumerates every interleaving of these replies:
- opening (full / first map / null / IPC failure / rejection)
- one watcher fetch
- run 2's failure fetch
- a held reply
- a whenComplete reply

After every step it asserts the invariants below. A seeded subset is fine if the full set is too large. Report the count.

## Invariants (assert after every step of the ordering test)
1. The applied watermark never decreases.
2. The pane never shows a map whose run has ended, unless that map is the full world the run produced.
3. A full world on screen is replaced only by a newer full world.
4. A failure the pane recorded is never cleared by an older reply.
5. neverBlank, made real (item 9).

## Must fix
1. **Monotonic watermark (Codex HIGH :620).**
   - The opening reply can never lower appliedSeqRef.
   - A stale opening reply that arrives after a recorded failure is dropped.
   - F9-3's "opening full world replaces a live first map" exception applies only while that first map's run is live.
   - openingWorldClears asserts the wrong behaviour today. Rewrite it so the stale reply leaves the failure in place.
2. **Replies carry their run (Codex HIGH :610).**
   - worldGet returns the run that owns the map it read (worldHost.ts:747 can move a map to another run).
   - The gate drops a provisional map whose run has ended.
   - Red test: Codex's ordering, where the opening reply lands after run 2's end is recorded but before its failure read applies.
3. **Rejected opening fetch (Codex MED :665).** It goes through the gate: no error is set over a full world installed meanwhile. Keep the compile rejection handler separate.
4. **whenComplete (Codex MED :497).** It captures the generation and sequence, validates them through the gate, and advances the watermark when it installs a world. Add a deferred same-root retry test.
5. **Held replies (Codex MED :481).** They carry their generation and sequence and are revalidated on release. Add the ordering (held reply, then a newer failure applied, then release) to bannerKept.
6. **The failure's world is shown (Opus I-1 :779-784).**
   - A failure fetch that brings back a newer full world puts that world and then shows the banner.
   - bannerKept asserts which world is on screen.
   - Never mark a fetch applied without applying its world.
7. **Delete the render-time `docRef.current = doc` (Opus I-2 :384).** Only `put` writes it.
8. **Ended-run records are bounded (Codex MED :717; Opus N-8).**
   - Hold an end only while an attach or fetch that needs it is outstanding, and prune it when they settle.
   - The eviction test must still pass.
   - Add a test: 50 unrelated runs end with no request outstanding, and the record holds none of them.
9. **neverBlank made real (Codex LOW :99 and WorldViewSources :108; Opus N-5).**
   - The fixture tracks which run or compile is live.
   - A progress bar passes only if that run is live.
   - A retryable error requires "Try again" exactly, not "Choose another folder".
   - Assert it after every event and every reply, failureNewest included. If failureNewest then fails, that is a bug: report the cause.

## Rulings on the NITs
- N-3: an opening failure older than the watermark is dropped like any stale reply. A current one over a first map shows the banner over the map, with Try again.
- N-4: document in WorldView.tsx's header why own-compile answers don't advance the sequence (worldClient.ts:590).
- N-6: label openingFailOverMap and the worldProgressPace F9-4 test "regression pin" in their names.
- N-7: name endedPerWorld as a mutant witness in its comment.

## Then
- Mutants on the gate (each input it checks), the watermark, the run check, the held revalidation, the prune and the strengthened helper. Give an equivalence argument for each survivor.
- Changed-line coverage at the FINAL sha.
- Static.
- The suite on all OSes.
- The 3-OS soaks (120 each).
- A CI-1 draft PR, closed after its run.
- §19 in flakes-report.md.
- A report under 300 words.
- Batch hygiene as before: a cause report before each head's runs, and cancel superseded runs, since the queue is about an hour deep.
- Parse-check any patch locally before you dispatch it.
