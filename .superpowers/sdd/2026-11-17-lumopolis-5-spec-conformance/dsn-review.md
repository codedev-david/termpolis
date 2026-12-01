# DSN review (Designer fixes)

Branch origin/batch/dsn at 0853eedc, on origin/main 572f6c2c (30 commits, test-then-fix pairs).
Scope: D1, D2, D3 (pane and agents), D6, D7, WP3. D4, D5, D8, D9 and D10 are out.

## Round 1 (Opus)

**Verdict: LAND AFTER FIXES**

The core is sound:
- All design writes go through the designer under one `designLock`, and one annotation store instance is shared by the store wrapper and the designer.
- The world host now refuses `design:` keys.
- D2 re-reads under the lock.
- The D3 hold saves nothing until a yes.
- The propose refusal runs before any save or register.
- The approved strings match signoff-decisions.md word for word.

One gap defeats the D3 confirm for a plausible agent reply (finding 1). Four MINORs are edge paths in the pane and in D2/WP3, and should be fixed in the same round.

How this was reviewed:
- Read the whole source and test diff at 0853eedc.
- I did not run the tests locally. The review was read-only from `git show`, and the working tree is main 572f6c2c.
- Greps of the added lines found no `.at(`, `??=`, `||=`, `replaceAll`, `findLast`, `hasOwn` or `structuredClone` in renderer or shared code.
- No exec, spawn or process/network enumeration was added in main.

### MAJOR

**1. D3 measures a district's buildings when the remove op runs, so a reply that removes the buildings first and then the district skips both the question and the agent refusal.**

- Where:
  - src/shared/world/designPatch.ts:300-304 (the `default` case of `applyOne`)
  - src/main/world/designer.ts:327-328 (`refuseRemovals`) and :368-374 (the refine hold)
- Scenario (refine):
  1. The person types "remove Core" in the Change the design box. Core holds api and db.
  2. The agent answers `[{op:"remove",id:"api"},{op:"remove",id:"db"},{op:"remove",id:"core"}]`, which is a natural way for a model to express it.
  3. When the third op runs, Core is empty, so `held` is 0 and `removed` stays [].
  4. The refine saves at once with no question. Two buildings and their notes are gone with no undo: exactly the data loss row #12 was approved to close.
- Scenario (agent): the same ops through `world_propose` also pass `refuseRemovals`. The DSN 2026-11-28 ruling says an agent removing a district that has buildings is refused, and from the stored design's view this one had buildings.
- Fix:
  - Compute removals against the input doc, not at op time: for each district in `doc` that is absent from `work`, count the input doc's buildings in it that are absent from `work` (or simply all of the input doc's buildings in it). Push one `DistrictRemoval` per such district with a count above 0.
  - Keep the at-op-time count for buildings that the same patch added and then removed with the district.
  - Add a designer test (refine holds; propose refuses) and a designPatch test for the remove-buildings-then-district order.
  - If the owner rules that emptying a district building by building is acceptable for agents, record that in signoff-decisions.md. The refine path still needs the fix.

### MINOR

**2. The D3 question can open on top of another pane dialog, so two dialogs are up together.**

- Where:
  - src/renderer/src/components/World/WorldView.tsx:433-440 (`askLink.confirmRemoval`)
  - :1225-1232 (`dialogOpen`/`paneModal`)
  - :1406
- Scenario:
  1. A design refine is running. The pane is not modal while it thinks, so the person opens Export, Documentation or Build it.
  2. The refine comes back held, and `confirmRemoval` mounts `RemoveDistrictConfirm` beside the open dialog.
  3. Two `role` dialogs sit under the scrim, and two focus traps compete for Tab. This breaks the "never two up together" invariant (A11Y fix round 1, I1) that `openExport` enforces through `paneModal`.
  4. Esc answers the question first (its slot comes before `building`/`exporting`), but focus may be left in the other dialog's trap.
- Fix (either one):
  - Have `confirmRemoval` close Build it/Export first (`setBuilding(false)`, `setExporting(null)`, cancelling the picture frame), then show the question.
  - Or turn off the toolbar's Export and Build it, and refuse `openExport`, while `askBusyRef.current` is set for a design.
- Add a WorldViewSources test: open Export, call `confirmRemoval`, and expect one dialog.

**3. A newer ask while the question is up leaves the question showing, and its Remove then does nothing.**

- Where:
  - src/renderer/src/components/World/useWorldAsk.ts:224-226
  - src/renderer/src/components/World/WorldAsk.tsx:115-119 (`onTranscript` calls `ask(t)`)
  - WorldView.tsx:433
- Scenario:
  1. The person starts a voice capture while a long refine is thinking (the mic is enabled during 'thinking'). The transcript arrives after the D3 question has opened.
  2. `ask()` then calls `cancelCurrent()`, so main drops the held change and the old continuation will return at `current.current !== askId`. The question stays up because nothing answers it.
  3. The person clicks Remove. The dialog closes, nothing is removed, and nothing says so. The newer ask runs instead.
- Fix:
  - When an ask is replaced or cancelled, answer any open removal question no. For example, `useWorldAsk.cancelCurrent()` can call a new `link.dropRemoval?.()` that runs `answerRemoval(false)`.
  - Or have `confirmRemoval` return a handle that the hook rejects when `current.current` changes.
- Test: the hook asks while `confirmRemoval` is pending; expect the dialog gone.

**4. D2 does not cover service names: a refine's `setRuntimeNames` overwrites names an agent set while the refine's agent ran.**

- Where: src/main/world/designer.ts:178-185 (`partState`) and :188-193 (`unchangedSince`).
- Scenario:
  1. A refine's agent reads the design, and `api` has no runtime names.
  2. While it runs, a `world_propose` sets `runtimeNames.api = ["orders-api"]`.
  3. The refine replies with `setRuntimeNames api ["api"]`. `partState` for a building omits `doc.runtimeNames[id]`, so `unchangedSince` passes and the agent's names are silently replaced.
  4. This is the lost write D2 exists to stop, on the one field a building keeps outside its own object.
- Fix:
  - For a `setRuntimeNames` op, include `doc.runtimeNames?.[id]` (and `runtimeHandSet`) in the compared state.
  - Keep it out for other ops, so the existing test ("service names added meanwhile ... are not a change", worldDesigner.test.ts) still holds for a `describe`.
  - Add the it.each row.

**5. WP3: a refine or confirm that main refuses because a newer Termpolis saved the design shows the B7 text but leaves the pane editable.**

- Where:
  - src/renderer/src/components/World/useWorldAsk.ts:194-200 (`fail`), :218 and :233
  - WorldView.tsx:1035-1043 (`refused`, which covers annotate only)
- Scenario:
  1. The design is open.
  2. A newer Termpolis on a linked machine, or the same profile, saves it.
  3. The person types a change. Main refuses with WORLD_SAVED_BY_NEWER, and the box shows that error.
  4. The Change the design box stays on, and cards keep Confirm/Edit. Every further try is refused again.
  5. The brief's "a late refusal switches the pane to read-only" holds only for annotate.
- Fix:
  - When `fail` gets `savedByNewerNotice()` on a design, hand it to the pane, for example `link.setDoc({ ...doc, savedByNewer: true })` through the same status-only path `refused()` uses.
  - Add a useWorldAsk/WorldAsk test that a B7 refusal turns the box off.

### NIT

**6. A design annotation is written before the design save, so a failed save reports failure but the note appears on the next load.**

- Where: src/main/world/designer.ts:394-403.
- Scenario: `deps.annotations.add` succeeds, then `save(merged)` throws ENOSPC, and the pane shows the failure. On the next open, `withAnnotations` merges the stored note, so the change the person was told failed is there.
- This matches the host's existing order, so it is not new behaviour.
- Fix: either save the design first and then add the note, or accept the order and word the failure as not certain. A test exists for the failure message only.

**7. An agent's `world_annotate` on a design a newer Termpolis saved gets "Could not save the annotation.", not the B7 reason.**

- Where: src/main/world/worldGatewayTransport.ts:305-312.
- The pane's IPC path (`designAnnotateErr`) passes WORLD_SAVED_BY_NEWER through, so the two surfaces disagree.
- Fix: pass WORLD_SAVED_BY_NEWER through as is (and for host worlds too, if the host throws it), and add the it.each row.

**8. A held refine result reports `applied` above 0 and the unchanged doc, though nothing was saved.**

- Where: src/main/world/designer.ts:369-374.
- The renderer branches on `confirm` first, so nothing misreads it today. A future consumer that logs or counts `applied` would count a change that was never made.
- Fix: return `applied: 0` with `confirm`, or document the field as "would apply".

**9. The WorldView WP3 test builds the read-only card itself, so its "no Confirm" check tests cards.ts, not the pane.**

- Where: tests/renderer/world/WorldView.test.tsx:1911.
- The `viewer().load` assertion before it does pin the marking. But `renderCard(buildingCard({ ...doc, savedByNewer: true }, 'b1'))` passes even if the pane kept rendering its open card from the unmarked doc.
- Fix: open the card before the refusal, then assert the pane's own rebuilt card has no `[data-confirm]`. In 2D, the `partCard(doc, id)` effect covers this.

**10. A held change stays in main's `held` map if the renderer never answers (renderer crash or reload).**

- Where: src/main/world/designer.ts:373.
- It is harmless: every refine and every cancel deletes it first, and `confirm` re-checks `stillMine` and D2. Note it so nobody assumes the map is bounded by open panes.

### Verified, no finding

- **D1 lock ordering.**
  - `annotate`, `refine`'s apply, `confirm` and `propose` all write under `designLock(key)`.
  - The agent run holds no lock.
  - Index.ts shares one `worldDesignAnnotations` instance between the store wrapper and the designer.
  - The world host refuses `design:` keys (worldHost.ts ~1224).
  - Both `world:annotate` and `world_annotate` route design keys to the designer.
  - The concurrency tests use a slow store load, so a writer outside the lock would fail them.
- **D2.**
  - The check runs inside `mutate` under the lock, against the doc loaded there, so there is no window between read and apply.
  - Notes (claims) are excluded, so a person's confirm meanwhile does not block a refine.
  - `confirm` re-checks against the refine's read doc.
- **D3 pane.**
  - Cancel is the first focusable and gets focus.
  - `role="alertdialog"` and `aria-label` equal the visible question.
  - The Esc cascade, the scrim and inert all include `removing`.
  - A second question answers the first no.
  - The `[worldKey]` cleanup answers no on a world switch, home or unmount. Passive effects flush before the hook's continuation resumes, so nothing leaks across worlds.
  - A no calls `worldDesignCancel`. IPC order keeps that cancel ahead of the next refine.
  - Empty-district removal does not ask.
- **D3 agents.** The refusal comes before any save on the key path, and before save and register on the new-design path. None of that change's other edits apply. Tests cover both paths.
- **D6 and D7.**
  - `[null]` is skipped while an explicit `[]` still clears.
  - The binary search terminates (`mid=(lo+hi+1)>>1`). Its test bounds long joins below 30 and checks the "more parts not shown" count.
- **WP3 in main.** `writable()` is checked before the agent runs, and again under the lock in `mutate` for refine, confirm, propose and annotate. Tests cover a design that turns newer mid-run and while a removal waits.
- **Strings.** D3 question (singular and list forms), Cancel/Remove, "Lumopolis left the design as it was.", DESIGN_CHANGED, DESIGN_NEEDS_PERSON and B7 in worldStore.ts and worldNotes.ts all match the approved text.
- **EDR and ES2020.** Nothing found.

## Round 1 (Codex, job d07a14d72cfc13ab-fda9f5cc30f3, 0853eedc) — HOLD
- HIGH worldStore.ts:265 WP3: version-99 design written after refine's final load and before its save -> store trusts cached version check, overwrites with v1. Probe /tmp/dsn1/tests/probe/review.test.ts:168.
- HIGH designer.ts:377 D3: hold removal of Core, replace with held removal of Other, send stale Core confirmation -> main removes Other (confirmation carries only the design key). Probe :132.
- HIGH designer.ts:168/:178 D2: concurrent rename of a child of the removed district, runtimeNames change, or creation of the edge it adds all evade DESIGN_CHANGED. Probe :80.
- MEDIUM worldHost.ts:1123 D1: host compile RPC with a design: key + snapshot replaces the design outside the designer lock. Probe :141.
- MEDIUM useWorldAsk.ts:218/:233 WP3: refine/confirm newer-version refusal shows error but Change the design stays enabled. Probe late-refusal.test.tsx:9.
- LOW worldGatewayTransport.ts:312 / worldHost.ts:1224: world_annotate on v99 says "Could not save the annotation"; host says "No world with that key." Probe :196.
- Verified OK: interleaved note once, unrelated edit survives, newer refine wins, switch/close/new question invalidate prompt, atomic agent refusal, D6, D7. 6269 pass / 2 fail (both fail on base).

## Round 2 (Opus, 80641073)

**Verdict: LAND AFTER FIXES**

All 12 items are fixed, including each of Codex's scenarios:
- A stale yes for Core is refused with DESIGN_REPLACED, and the change held for Other keeps waiting.
- D2 now catches a rename of a child, a change to runtimeNames, and the line the reply adds.
- A v99 file written mid-refine is kept, apart from the documented microsecond gap.
- Host compile and notifyChanged refuse design keys.
- A late B7 turns the box off and makes the pane read-only.

Nothing in this round regressed the non-design callers. One MAJOR remains. It is **not caused by this round**: it is already on main through the host path. It sits in the design-annotation path that DSN D1 took over, and I reproduced it at this head. The rest are LOW or NIT.

How this was reviewed:
- Read `git diff 0853eedc 80641073` (source and tests) and skimmed the whole package diff from 572f6c2c.
- Ran the 13 changed test files in the dsn worktree: 1078 passed.
- Ran a throwaway probe (deleted afterwards, as was the node_modules junction) with the production wiring, `withAnnotations(createWorldStore)` plus the shared annotation store. I ran it against this head and against 0853eedc's designer.

### MAJOR

**1. An agent's note on a design shows twice, and every later save of the design adds two more copies.** This was already on main, and the D1 path still has it.

- Where:
  - src/main/world/annotations.ts:609 (`mergeAnnotations`)
  - :653 (`withAnnotations.save`)
  - src/main/world/designer.ts:436-439 (annotate)
- Cause:
  - `mergeAnnotations` takes out only person-evidence and runtime claims before it adds the stored ones.
  - An agent note from world_annotate carries `transcriptStep` evidence (AGENT_EVIDENCE), so the file's copy is kept and the store's copy is added again.
  - `withAnnotations.save` writes that merged doc back, and the next load merges once more.
- Scenario, measured with the probe:
  1. An agent calls `world_annotate` on design api. The pane's next load shows the note 2 times.
  2. A second annotate leaves the first note at 4.
  3. Starting again: one agent note, then 3 world_propose renames, and the card holds the note 8 times. The count rises by 2 with every refine, yes, propose or annotate. Nothing caps the claims in the doc.
  4. On main (the host saves the merged doc) and with 0853eedc's designer, the first load already showed 3 copies.
- Fix:
  - In `mergeAnnotations`, drop every claim of the item that deep-equals one of its stored claims (`own`) before adding `own`. That makes the merge idempotent for every evidence kind, and it also cleans up files that already hold copies.
  - Better still, `withAnnotations.save` takes the stored claims out before it writes, so a design's file never holds annotation claims at all.
- Tests:
  - A withAnnotations test with a `transcriptStep` claim, saved and loaded three times, expecting exactly one copy.
  - A designer test: agent annotate, then propose, then load, expecting one copy.
- If the owner rules it out of DSN's scope, it needs a tracked 2.0-blocker entry in signoff-decisions.md, not silence.

### LOW

**2. A save refused late as "saved by a newer Termpolis" leaves the refused change in the store's in-memory copy, so a later load in the same session shows it.**

- Where: src/main/world/worldStore.ts:299 (`shadow.set(name, structuredClone(clean))` in the new beforeRename path).
- Before this round, `writable()` refused a newer design before any save, so a design change never reached the shadow. Now the late path stores the refine's, yes's or annotate's doc there.
- Scenario:
  1. A refine renames db. A newer Termpolis writes the file just before the rename, and the pane shows the B7 refusal.
  2. The person goes home and opens the design again. `load` returns the shadow, so db is shown renamed (marked saved-by-newer), though that change was refused.
  3. The same happens for an annotate refused late: its runtime names, or an agent note, are in the shadow doc. `addClaim` merged them in before the save, and the merge keeps non-person claims. So the item 9 symptom (a note shown after the failure) comes back for this session.
  4. The item 9 test (worldDesigner.test.ts, "a design a newer Termpolis saved just before the write stores no note") checks only the annotation store, not the next load.
- Fix:
  - On the late path, do not keep the refused copy: `shadow.delete(name)`, so the next load shows the newer file's view, as a fresh open would. For designs at least, the designer could pass an option.
  - Extend that test to load again and expect neither the change nor the note.

**3. The comment's reason for the remaining gap is the wrong way round, and the gap can be closed.**

- Where: src/main/world/worldStore.ts:284-288.
- The gap only matters when a newer version writes between this version's read and rename. A lock file that this version takes around the check and the rename, and that later versions are required to honour, closes it for every version from this one forward. Only future writers are on the "newer" side, and they can be made to honour the lock. The storeFiles lock behind `withAnnotationFileLock` is a ready pattern.
- Fix: either take a cross-process lock around the check and the rename, or correct the comment and record the residual as accepted in signoff-decisions.md.
- NIT: a source comment should not point to dsn-report.md, a working file under .superpowers/sdd.

**4. Every save of every world now reads and parses the whole previous file.**

- Where: worldStore.ts:289-301.
- This includes the host's compile and watcher recompile saves of large project worlds. It doubles disk reads and JSON parsing per save on the worker, for a race that only a newer version on the same profile can cause.
- Fix:
  - Remember the size and mtime of the file as this store last read or wrote it.
  - Before the rename, `stat` the file, and read and parse it only when those have changed.

### NIT

**5. The host's annotate on a design key now runs a full `st.store.load` of the design file in the host.**

- Where: worldHost.ts:1236.
- That load runs outside `serial`, and it can copy aside or move aside a design file from the worker.
- A WorldReadError from it reaches the agent as "Could not save the annotation." rather than as the no-design text.
- It is reachable only when the transport has no design deps. That is acceptable, but a version-only read would avoid the side effects.

### Verified, no finding

- **Item 1.**
  - Attribution against the design before the change covers several orders: buildings removed one by one, then the district; buildings moved out, then the district removed, then the buildings removed; buildings added and then removed with the district. In each case the pane holds the change for a yes and world_propose refuses it.
  - Moving the buildings out and removing only the empty district asks nothing, which is correct because nothing is lost.
- **Item 2.**
  - Ids are unique for the life of the process.
  - `confirm` deletes the held change before its first wait, so a second yes with the same id is REPLACED.
  - A mismatched id leaves the held change waiting.
  - A refine started from another pane deletes the held change and bumps, so the first pane's yes is refused.
  - The IPC turns a missing or non-string id into '', which matches nothing.
- **Item 3.**
  - D2 now covers: a removed district's buildings with their names, their service names and the hand-set flag, and the lines touching them; a removed building's service names and lines; service names under setRuntimeNames; and the lines between parts the ops name.
  - Claims are still stripped, so a person's confirm does not block a change.
  - The rows "describe ignores runtimeNames" and "move into a district ignores new members" still hold.
- **Items 5 and 3 (callers).**
  - `worldClient.compile` and `notifyChanged` always derive the key from an absolute folder root, so no legitimate path sends `design:`.
  - planFor passes a linked plan in opts with a project key, which is unaffected.
  - world_read on a design goes through `designer.readDesign`, and world:annotate and world_annotate route design keys to the designer.
  - The e2e uses the pane flow (4b and 4c soaks are green on all three OSes).
- **Items 6 to 8 (races).**
  - `asking` is set before the wait and cleared after it. `cancelCurrent` (ask, cancel, root change, unmount) nulls `current` before `dropRemoval`, so the resolved no returns at `current.current !== askId`. The question goes down, and main had already been cancelled through `stopCurrent`.
  - The question hidden behind Build it, Export or Documentation is answered no by the `[worldKey]` cleanup on a world switch or a close. Esc on the other dialog does not answer it.
  - `paneModal` and the scrim follow `removalShown`.
  - The `readOnly()` effect runs once per root, is guarded by `mountedRef`, and marks the doc only if it is not already marked.
- **Items 9 to 12.**
  - Item 9: a failed save stores no note in the annotation store, and a list that fails afterwards answers the saved doc. The runtime-names file is briefly stale between the save and `add`, but every read merges the store's newest runtime-names note.
  - Item 10: B7 is passed through in the transport and in the host.
  - Item 11: a held result reports applied 0.
  - Item 12: the WorldView test now asserts on the pane's own 2D card.
- **Tests.** The item 2 test sends exactly Codex's stale Core yes. The item 4 designer test writes v99 after the refine's last load and before the save. The WorldAsk B7 test covers both a refused change and a refused yes.
- **Strings.** None of the new user-facing text falls outside the DSN 2026-11-28 list. The only new text is the host's internal "worldHost: a design is written by its designer", which no user surface shows.

## Round 3 (Opus, 198c2fa2)

**Verdict: LAND AFTER FIXES**

F1, F2, F3 and F5 are fixed as ruled. F4 does what it says for one save at a time. But it opened one hole: a load that runs during a save, and sees the newer file there, makes that save skip its read. I reproduced this. It is a regression against 80641073, which always read again, and the fix is two lines. F1 fixes the duplicates but leaves the design file holding the agent's notes, so those notes escape the per-item cap and a failed note store. That is older than this round, but the bar is no known bugs. Everything else is NIT.

How this was reviewed:
- `git range-diff` shows all 32 rebased commits as `=` (3429f0f3..80641073 -> 2e0856a4..3f70fb7d), so 198c2fa2~2 is 80641073's content. d0610c66 touches only threeRenderer.ts.
- Read `git diff 198c2fa2~2 198c2fa2` (source and tests), and the designer's annotate, save and open, `withAnnotations`, the host's annotate and read, and `retryLocked`.
- Ran the 4 changed test files in the dsn worktree: 289 passed.
- Ran a throwaway probe, deleted afterwards along with the node_modules junction. It used the real `createWorldStore`, plus `withAnnotations` with `createAnnotationStore`, on a temp dir on Windows (NTFS).

### LOW

**R3-1. A load that sees a newer Termpolis's file while a save is in flight makes that save skip its read, and the save overwrites the newer file.** This is a regression from F4.

- Where:
  - src/main/world/worldStore.ts:268 (`if (at) seen.set(name, at)`, which runs before the `isNewerWorld` branch at :271)
  - :324 (`same(await look(file), seen.get(name))`)
- Cause:
  - `seen` means "what this store last saw", not "what this save checked".
  - A `load` is not serialised against a `save`: save waits only for a load already running when it starts. So a load can start during the save's `writeAtomic`. That happens routinely, for example the host's `read` handler (outside `serial`) or the pane's `readDesign` (outside `designLock`) while a compile or refine saves.
  - That load records the newer file's size and mtime in `seen`, and it sets `newerOnDisk` to true.
  - The save's `beforeRename` then finds the file "unchanged since last seen", skips the read and renames over it.
- Probe:
  1. Save v1.
  2. Start a save. Inside its `beforeRename` stat, write a v99 file and run `store.load`. The load answers `savedByNewer: true`.
  3. The save completes. The disk holds **version 1**, and `mine.savedByNewer` is undefined.
  4. At 80641073 the read before the rename would have found v99 and kept it.
  5. Afterwards, `newerOnDisk` is true while the disk holds this version's file. Saves go to the shadow until the next load.
- Reachability:
  - It needs a newer Termpolis writing the same profile at the same moment, so it is as rare as the base race. See R3-4: the single-instance lock makes that near-unreachable.
  - But it defeats the guard exactly when this store has positively seen the newer file, which is a logic bug and not just a timing residual.
- Fix (both cheap; do both):
  - (a) In `loadNow`'s `isNewerWorld` branch, `seen.delete(name)`. A newer file is never "seen", so the next look always reads.
  - (b) In `beforeRename`, refuse without reading when `newerOnDisk.get(name) === true`, because a load meanwhile found it newer. This also covers the stale-`newerOnDisk` tail.
- Test: the probe above, as a worldStore test that expects the v99 file kept and `savedByNewer` true. Mutants:
  - drop (a) alone: the test still passes, because (b) catches it;
  - drop (b) alone: the test still passes, because (a) catches it;
  - drop both: the test goes red;
  - for (a) on its own, a second test: a load sees v99, then a save runs with `newerOnDisk` forced back to false, and the save must still read.

**R3-2. A design's file still holds every agent note, so agent notes escape the per-item cap, and a note whose store failed still shows.** This is older than this round: the bake is from main and the order from Round 1 item 9. F1 hid only its duplicate symptom.

- Where:
  - src/main/world/annotations.ts:614 (the merge keeps every doc claim not equal to a stored note)
  - :659 (`withAnnotations.save` writes the merged doc, stored notes included)
  - src/main/world/designer.ts:436-439 (annotate saves the doc with the new note before `annotations.add`)
- Scenario A, measured: 21 distinct agent notes on one part of a design, through the real wiring (load, `addClaim`, save, `add`).
  - The annotation store holds 20 (`MAX_ANNOTATIONS_PER_ITEM`).
  - The next load shows **21**, the evicted "note 0" first. It is no longer equal to a stored note, so the copy in the file is kept as if it were the design's own claim.
  - Each further note adds one, so an agent's notes on a design are unbounded on the card and in the file.
  - Person notes are capped correctly, because they are replaced.
- Scenario B, by reading:
  - An agent's `world_annotate`, or a runtime-names edit, on a design: the save succeeds and `annotations.add` then fails (EIO, or a lock past its deadline with a write error).
  - The agent or the pane gets DESIGN_SAVE_FAILED.
  - The design file already holds the agent note (kept by the merge, because it is not yet stored), or the new `runtimeNames` (`addClaim` set them, and the merge copies `doc.runtimeNames`).
  - The next load shows the note or the service names that were reported as not saved. This is the mirror of item 9.
  - The existing test (worldDesigner.test.ts, "a failed annotation write or design save is a friendly error") uses a person note and does not load again, so it cannot see this.
- Fix: the R2 "better still".
  - `withAnnotations.save` writes the doc with every claim deep-equal to a stored note taken out. Any runtime names that come only from the store's edited claim are reverted to the doc's own. In short, it writes `doc` as passed, minus the stored notes, not `merged`.
  - The designer's annotate saves `{ ...doc, generatedAt }` without the new claim, and keeps `addClaim(saved, ...)` only as the answer for when `list` fails.
  - Then a design file never carries stored notes. The cap and eviction apply, and a failed `add` leaves nothing on disk.
  - F1's dedupe stays as the cleanup for files that already hold copies.
- Tests:
  - 21 agent notes, expecting 20 shown.
  - An agent note, then a runtime-names annotate, with `add` rejecting, then a load: expect neither.
- If ruled out of DSN, it needs a tracked entry in signoff-decisions.md.

### NIT

**R3-3. The F3 comment says the accepted gap is "a few microseconds on a local disk".**

- Where: worldStore.ts:319-320, with :216.
- The rename runs under `retryLocked`. When Defender, the indexer or a reader holds the target, the gap between the look and the rename grows to about 1 s (100+200+300+400 ms of waits). A newer writer is also most likely in exactly that window.
- Fix: say "up to about a second when the rename waits out a held file". The ruling (accept the gap, no lock) is unaffected.

**R3-4. F4's residual (same size, same mtime) is not realistic. If anything is added, compare the inode, not the ctime or a hash.**

- Soundness, checked point by point:
  - The values recorded after a write come from the temp copy before the rename. A rename keeps size, mtime and file id on NTFS, ext4 and APFS. The "recompile reads nothing" test passing on this NTFS box confirms it for Windows.
  - A load records the stat taken before its read, so a write between the stat and the read is read by the next save. The exception is R3-1.
  - A failed stat, a missing file and a failed temp stat all read.
- The false negative needs all of these:
  - a newer Termpolis writing the same profile concurrently. Electron's `requestSingleInstanceLock` (index.ts:4476) is keyed on the userData folder, so two versions on one profile cannot normally run at once;
  - a file of the same byte length. That is plausible, because a version bump from 5 to 6 keeps the length;
  - an mtime in the same timestamp tick as this store's last read or write. The tick is coarse: about 1-16 ms on NTFS and ext4, 10 ms on exFAT, 1 s on HFS+, 2 s on FAT32.
  - NFS attribute caching only matters across machines, and the singleton lock covers that.
- So it is acceptable as is.
- If a cheap belt is wanted, compare `ino`, read with `stat(file, { bigint: true })` so NTFS 64-bit ids keep their precision:
  - a temp-plus-rename writer always yields a new inode, whatever its size or mtime, and the rename keeps the temp copy's inode, so recording it from the temp copy stays right;
  - do not use ctime. A rename changes it after the temp copy was stat'ed on Linux, so every save would read;
  - a hash of the first bytes costs an open and a read, and catches nothing the inode does not.

**R3-5. The host's B7 check reads the design file without `retryLocked`.**

- Where: worldHost.ts:1139.
- A design file held for a moment (Defender or the indexer, EBUSY or EPERM) answers "No world with that key." instead of the B7 sentence.
- It is reachable only when the transport has no design deps, the same narrow case as R2 F5.
- Fix: `retryLocked(() => fsp.readFile(...), sleepMs)` from storeFiles. Optional.

### Verified, no finding

- **F1.**
  - The dedupe compares the whole claim (`isDeepStrictEqual`: text, state, evidence with ref and excerpt). Evidence order matters. Key order does not.
  - It drops only doc claims, never stored ones, so a legitimate second identical note survives. Traced: two agents add the same words, state and evidence. The store holds `[c, c]`, the file holds `[c]` (both doc copies equal a stored one), and the load shows 2. That is correct.
  - Notes cannot be deleted from the store (no delete API). A person re-adding a note copied away (HOLD-B #37) goes through `add`'s moved-record path, which F1 does not touch.
  - Person claims are still replaced wholesale (`isPerson`), and runtime claims are still filtered, with names taken from the store's newest edited claim. The person and runtime paths are unchanged.
  - Claims reach the file via `cleanClaim`, and `validateWorld` only checks claims, never rewrites them. So the copy in the file stays deep-equal to the stored one across load and save, and `upgradeSavedWords` does not touch claims.
  - Project worlds go through the same merge in the host's compile and annotate. A compiler claim that equals a stored note now shows once, which is an improvement.
- **F2.**
  - On the late path, `shadow.delete(name)`, `newerOnDisk` is true and the doc is marked. The designer's `save` turns the mark into WORLD_SAVED_BY_NEWER, and the next load shows the newer file's lenient view.
  - For project worlds this differs from the early path, where the compile's copy is kept in the shadow. It matches a fresh open and self-heals on the next compile, so it is acceptable.
  - The item 9 test now loads again and sees neither the change nor the note.
- **F3.** No lock file. The reason is now right: only a later version can be the newer writer, and it cannot be made to wait. The pointer to dsn-report.md is gone. See R3-3 for the size of the gap.
- **F5.**
  - It reads only `<userData>/world/<worldFileName(key)>` with `isNewerWorld`. That is the same folder and name the host's store uses (`createStore(msg.userDataPath)`).
  - It never goes through `st.store.load`, so there is no backup, no move-aside and no WorldReadError. A missing file, a file this version saved and a broken file each answer the no-design text.
  - It runs outside `serial` and reads only.
- **Rebase and callers.**
  - `WorldStoreDeps.stat` is optional, and `fsp.stat` satisfies `FileSeen`. The two `createWorldStore` callers (index.ts:2854 for the designer and :3022 for the host deps) are unchanged.
  - `writeAtomic`'s `beforeRename(tmp)` has one caller.
  - A rename that throws leaves `seen` at the old file's values, which is still the file on disk.
  - Host compile and annotate and the designer's refine, confirm, annotate and propose all go through the same save and load. Nothing else writes world files.

## Round 4 (Opus, ca5e7d69)

**Verdict: LAND**

All five rulings are in as ruled. I found no way to lose a person's or agent's note, a design-set service name or the hand-set list, and no way to overwrite a newer file. One LOW is left, and it is cheap enough to fold in before landing. Everything else is NIT.

How this was reviewed:
- Read `git diff 198c2fa2 ca5e7d69` (round 3), plus `withAnnotations`, `addMissing`, `withoutStored`, the designer's annotate, and the worldStore load and save at ca5e7d69. The group.ts, stageCache and worldGroup changes in that range are main's 5b30f0ff, not DSN.
- Red first: at e6c7ce20 (tests only), 9 tests fail on the round 2 code: both R3-1 tests, the six designer R3-2 tests and R3-5. At ca5e7d69, the four changed files pass (309 tests). `tsc` passes for node and for the tests.
- Ran a throwaway probe of 7 tests on the real stores in a temp dir (since deleted, along with the worktree and junction):
  - P1: an old file with 25 notes, the store empty, two loads at once. Each shows N6..N25. The store holds each note once. A third load from a fresh wrapper leaves the store file's mtime unchanged. After a save, the file holds no notes and a fresh load still shows 20.
  - P2: old design-set names, and an old hand-set list whose claim the store lacks. Both names survive a load and a save.
  - P3: `addMissing` rejects. The note shows, stays in the file through a save, and the next load moves it.
  - P4: two identical notes on one part, the same note on another part. They show 2 and 1 and survive a save and a load.
  - P5: an old copy on part B of a note the store holds only on A. It moves to B, and A keeps one.
  - P6: see R4-1.

### LOW

**R4-1. Loading a newer Termpolis's design file moves its claims into the shared annotation store.**
- Where: src/main/world/annotations.ts:745-760. `withAnnotations.load` migrates from any doc, including one `store.load` marked `savedByNewer`.
- Scenario (probe P6, measured):
  - A design file at version 99 carries a claim on `api`.
  - This version opens it read-only. Its annotation store now permanently holds that claim as a note: there is no delete API.
- Why it matters: everywhere else WP3 never writes on behalf of a newer version's data. A later version that keeps some kind of claim in the design file would find that claim frozen in the store as an undeletable note, and shown twice by any build that also reads the file. `cleanClaim` also strips evidence kinds this version doesn't know before storing.
- Fix: skip the migration when `doc.savedByNewer`, and show the file's claims as they are. One line, plus a test: a v99 file with a note loads, and `list` is still `{}`.

### NIT

**R4-2. The catches for (b) and for the annotate answer can't fire with the real store.**
- Where: designer.ts:440 and :458.
- `createAnnotationStore.list` never rejects: `read` and `readMoved` both swallow errors and return `{}`. So the friendly error for a failed list read, and the fallback answer, are reachable only with an injected store.
- They're harmless. If they're kept: when the add evicted a note past the cap, the fallback `addClaim(mergeAnnotations(saved, before), ...)` would answer 21 notes.

**R4-3. The R3-1 (a) test spies on `Map.prototype.get` globally.**
- Where: worldStore.test.ts:943.
- It works and is restored in `finally`, but it changes every Map in the process during that save. A `deps` seam, or a store-level hook, would be less brittle. Optional.

**R4-4. Process: the `addMissing` and `withAnnotations` unit tests landed with the fix (ca5e7d69), not in the red commit.**
- `addMissing` couldn't exist before, but the migration tests "moves a note…", "a move that fails…" and "service names… only while the store holds a claim" could have been red first.
- The designer-level R3-2 tests in e6c7ce20 cover the same behaviour red first, so this is noted only.

### Rulings, verified

- **R3-1.** The `isNewerWorld` branch now runs `seen.delete` before it records anything (worldStore.ts:270-273). `beforeRename` refuses when `newerOnDisk` is true, without reading (:331-338). A save that starts with `newerOnDisk` true takes the early shadow path, so a true value at the rename was set by a load during this save. Two tests: one for (b), and one for (a) that forces `newerOnDisk` to false. Both are red at e6c7ce20.
- **R3-2.**
  - `withoutStored` leaves out of the file:
    - person claims and runtime claims, always;
    - each note seen stored, or seen past the cap in a file, per part;
    - the names of a part only while the store holds a runtime claim for it;
    - `runtimeHandSet`.
  - The annotate path saves without the new claim, so a failed `add` leaves nothing behind: tested for a note and for service names.
  - The migration moves only the file's newest 20 per part (`fileNotes.past`). Older notes would be evicted by the cap anyway, and keeping the file's newest 20 keeps the store's newer notes from being evicted by older migrated ones.
  - `addMissing` dedupes under the keyed lock and the file lock, honours the moved record, and writes only when it adds. So it is idempotent (P1).
  - A failed migration leaves the notes in the file, shown (P3).
  - Design docs are only ever built from `emptyDesignDoc`, with `claims: []`, so every non-person, non-runtime claim in a design file is an annotation copy. The migration can't take in design content.
- **R3-3.** The comment says up to about a second, with the retry timings.
- **R3-4.** No inode check, as ruled.
- **R3-5.** `retryLocked(() => readWorldText(file), sleepMs)` retries only EPERM, EACCES and EBUSY. A missing or broken file still answers no. Tested red first.

### Beyond the brief

- **(a) The test setup uses the wrapped store.** Correct: this matches index.ts:2854, and without it the designer tests would test a wiring the app doesn't have.
- **(b) A failed list before annotate gives the friendly error and saves nothing.** Correct and consistent: `withAnnotations.save` needs the same list. With the real store it is dead code (R4-2).
- **(c) Service names are left out only while the store holds a claim.** Correct and needed. Leaving them out because a claim was once seen would lose design-set names whenever the store's file later reads empty. P2 and the unit test cover it.

## Round 5 (Opus, f7035146)

**Verdict: LAND AFTER FIXES** (1 MEDIUM, 2 LOW, 1 NIT)

How this was reviewed:
- Read `git diff ca5e7d69 f7035146` in full: worldStore, worldHost, ipc, annotations and designer, plus the tests.
- Red first: the test files from 336e587f, run on ca5e7d69's src, give 40 failures in 5 files, which matches the report. Every D4-x test and the NIT 3 test is among them. At f7035146 the 5 files pass (434 tests). The probe :37 test pins documented behaviour, so it passes at both commits, as ruled.
- Ran a throwaway probe of 4 tests (PA to PD) on the real stores. The worktree, the junction and the probe are all deleted, and main's node_modules is intact.
- No user-facing string changed. D4-8 reuses the existing WORLD_READ_FAILED: "Lumopolis couldn't read this world's saved map. Try again in a moment."

### MEDIUM

**R5-1. A malformed annotations file now blocks every annotate on that design, permanently, and the message keeps saying "Try again".**
- Where:
  - annotations.ts:530: `readStrict` throws on a JSON parse failure.
  - annotations.ts:571: `listStrict` turns that throw into ANNOTATIONS_READ_FAILED.
  - designer.ts:442: annotate aborts with DESIGN_SAVE_FAILED before it calls `add`.
- Scenario (probe PA, measured):
  - The design's annotations file holds `{not json`.
  - Two annotates both fail. The pane shows ANNOTATE_FAILED, "Lumopolis couldn't save it just now. Try again."
  - The file is left as it was.
  - At ca5e7d69 the same probe answers ok twice: `add`'s `readForWrite` moved the broken file aside and wrote the notes.
- Nothing else ever repairs it:
  - `withAnnotations.load` calls `addMissing` only when `stored()` is non-null (annotations.ts:899), so a legacy file's notes never move either.
  - Every design annotate, from a person (ipc.ts:343) or an agent (worldGatewayTransport.ts:306), goes through this path.
- Fix: treat a file that does not parse as none, as list and readForWrite already do, so that `add` backs it up. Throw only for a file that is held after every retry or that cannot be read. Update the listStrict "does not parse" test and add a designer test: malformed file, annotate, ok, and a backup kept.

### LOW

**R5-2. When a person's service names fail to store and the restoring save also fails, the names reported as failed show on the next load.**
- Where: designer.ts:454 and :459. The names go into the file first (D4-5). If `add` fails, the restoring save is best effort.
- Scenario (probe PB):
  - The store holds `orders-api`.
  - The person sets `other`. The add fails (EIO) and the restore save fails.
  - The reply is the failure message, but a reload shows `["other"]`. The file wins because its names differ from the stored claim's.
- This breaks the Round 1 item 9 rule: nothing should turn up after a failure was shown.
- The existing test (worldDesigner.test.ts:1163) checks only the message.
- Fix options for the coordinator:
  - retry the restore;
  - answer that the names were saved, as the design's own;
  - or accept the double failure and document it, with a test asserting what shows.

**R5-3. "Even while the store cannot be read" holds only within a run.**
- Where: annotations.ts:884. `marked` lives in memory.
- Scenario (probe PC):
  - A legacy file's notes migrate, and the store file carries `#migrated`. The design file still holds its notes, because nothing saved it after the move.
  - The app restarts while the annotations file is held through every retry. The load takes the unmarked path and shows the file's notes.
  - Any note the store has evicted since then comes back for display. A save in that state writes those notes back to the file. The store is not touched, so the effect is display-only and goes away once the file can be read again.
- The report's sentence overstates D4-4.
- Fix: a best-effort design save without notes right after a successful move, so the file no longer carries them. Or document the limit.

### NIT

**R5-4. A pre-DSN file whose hand-set names are older than the stored claim now shows the old names.**
- Where: annotations.ts:795. When the file's names differ from the claim's, the file wins.
- Scenario (probe PD): the file has `api: ["old-name"]` and `runtimeHandSet: ["api"]`, and the store claim is `new-name`. The load shows `["old-name"]`, not hand-set.
- A main-era file gets into this state only through a race or a failed save after an add (host annotate on main), and Lumopolis has never shipped (v1.63.2 has no src/main/world). A file's hand-set mark on a part with a stored claim always means the names came from that claim, never from a design edit, so `fileWins` could require `!doc.runtimeHandSet?.includes(id)`.

### Rulings, verified

- **D4-1.** writeAtomic runs look, read, `ready()` and rename inside `retryLocked`. `ready` is synchronous with no await before the rename. An EBUSY retry looks again. The same size and same mtime limit is documented in the comment and pinned by the probe :37 test.
- **D4-2.** A non-compiled refused save deletes `shadow`. The compile passes `{ compiled: true }`. The designer's and the host annotate's saves pass nothing.
- **D4-3.** A savedByNewer doc skips `addMissing`. The probe :100 test is byte-equal on the store file and the sidecar.
- **D4-4.** The mark goes in the same atomic write as `addMissing`, even when nothing is missing. `add` and `copyRenamed` keep it, and `loses` accounts for it. A failed write leaves no mark. The probe :86 test passes. The restart case is R5-3.
- **D4-5.** Names are left out only when they deep-equal the claim's, and `[]` clears. The legacy hand-set flag migrates as a person claim. Probe :111 is a test. The edges are R5-2 and R5-4.
- **D4-6.** `add`, `addClaim` and `withClaim` are no-ops for an identical claim. A moved note re-added still shows (HOLD-B #37).
- **D4-7.** The read before the save is strict, and the fallback is `withClaim`, capped at 20 (probe :132). Its parse-failure scope is R5-1.
- **D4-8.** The host's `designRefusal` answers "No world with that key." only for ENOENT. A lock still held after the retries, an unreadable file or malformed JSON give WorldReadError, mapped in ipc to the existing WORLD_READ_FAILED words. ANNOTATIONS_READ_FAILED still maps to ANNOTATE_FAILED. No new string.
- **NIT 3.** The `deps.newerOnDisk` seam replaces the Map.prototype spy.
- **Round 4 items.** R4-1 is D4-3, done. R4-2: the catches are now reachable through listStrict, and the fallback is capped. R4-3 is NIT 3. R4-4 was noted only.

## Round 6 (Opus, 1aeba7e8)

**Verdict: LAND AFTER FIXES** (1 MEDIUM, 2 LOW, 3 NIT)

How this was reviewed:
- Read `git diff f7035146 1aeba7e8` for annotations, designer, worldStore, worldHost and ipc, plus the new Tx, interleave, designer and key-stability tests.
- Ran the 8 world test files from a `git archive` extract, with the 200-seed interleave test included: 489 passed in 95 s.
- Ran one throwaway probe (P1) on the real stores. The extract, the junction and the probe are all deleted, and main's node_modules is intact.

### MEDIUM

**R6-1. A write transaction on a design that does not read moves the design aside, then reports "No world with that key." (T3/T5)**
- Where: annotations.ts:1117. `migrate` calls `store.loadForWrite`, which is `load(key, true)`. Its `readOnly` is false, so worldStore.ts:332 moves the file aside.
- Scenario (probe P1, measured, for both `{not json` and `{"hello":1}`):
  - A load gives WORLD_READ_FAILED, as ruled.
  - Then any transaction on the key runs (an annotate from a person or an agent, an apply, a propose). `migrate` moves the design to a `.bad` file before the work runs, and the work sees no design.
  - The annotate answers DESIGN_NOT_FOUND, which ipc shows as "No world with that key." Every later load says the same.
- Why it matters: this is Codex R2 Medium :93 again ("moved aside and reported missing"), reached through the write path. T3 lets only "a write that replaces a file" move it aside, and nothing replaces this one.
- Fix:
  - `migrate` reads with `store.load`, which is read-only. An unreadable design then rejects with WorldReadError, so the transaction fails with WORLD_READ_FAILED.
  - The save's own `load(…, true)` still makes the dropped-items backup.
  - Add a test: a malformed design, then annotate, gives WORLD_READ_FAILED, and the file is unchanged.

### LOW

**R6-2. A `.moved` record's rename is fenced only once, not before each try.**
- Where: annotations.ts:688-691 (`writeMovedTx`) calls `writeMoved` (:479), which calls `writeAtomic(file, text)` with no fence. So `renameRetrying` gets no `before`.
- This is the same class as the seed-20 bug, fixed in this round for the store file:
  - The fence passes, then the rename waits out a held file (up to about 1 s).
  - Meanwhile the lock reaches 5 s and another writer breaks it: main's adoption, or the host's copyRenamed/add.
  - The delayed rename then lands over that writer's record. A note hidden under an id shows again. The effect is display only.
- Fix: pass `() => fenceTx(tx)` through to `writeAtomic` for the record, as `writeTx` does.

**R6-3. A transient EPERM or EACCES when creating the lock now fails at once.**
- Where: annotations.ts:189. Any error other than EEXIST throws AnnotationLockError immediately.
- On Windows, a lock file that another holder is deleting while a scanner holds it open can answer EPERM to `open(…,'wx')`. The test's own `third()` comment says so.
- T1 asks for a failure on exhaustion. Retrying EPERM, EACCES and EBUSY until the deadline would still never write unlocked, and would avoid a spurious "couldn't save" under contention.

### NIT

- **R6-4.** The fence-then-rename gap (annotations.ts:643-652, then the rename) is not written down. A holder whose lock is over 5 s old, whose rename lands after a breaker's whole transaction, wins over it. This is accepted elsewhere (worldStore's gaps, HOLD-C H4-2), but annotations.ts should say so too.
- **R6-5.** At attempt 6 with an undo still pending (:773), the transaction throws without taking the undo back, so a note reported failed can show. The undo (:816) also cannot tell its own claim from an identical one that another writer added and acknowledged (a person's note or names with the same text) between a lost try and a failed redo. Both need several rare events at once. Document them.
- **R6-6.** Adoption's catch writes the pending record outside the lock (:439). It is a main-only metadata file, so this is harmless. Note it as outside T1's scope.

### Questions asked

1. **Write paths.** These go through `transact`:
   - `add` and its undo, `addMissing`, `copyRenamed`;
   - `withAnnotations.save` for design keys, and the designer's annotate, refine apply, applyHeld and propose(key);
   - propose with a new id, through save;
   - the host's add and copyRenamed for project keys.

   The host refuses design annotates, so main is the only process that writes designs.

   These do not:
   - `adoptAnnotationAliases`: its own file lock, with a fence on the nonce only (project keys);
   - `.moved` renames (R6-2);
   - `migrate`'s move-aside of the design (R6-1).
2. **Fencing.** A holder that crashed leaves a lock that goes stale at 5 s and is broken. A slow holder that resumes is caught by the store text, the design text or the nonce, in that order with the nonce last, which is correct. The only gap is check-to-rename (R6-4).
3. **Compensating undo.** It is correct under the lock. A replaced names claim comes back only when no names claim exists. Identical claims are R6-5.
4. **Crash windows.**
   - A crash after the store claim and before the design save leaves a consistent before state (names) or after state (notes).
   - A crash after the migration's write leaves the key marked, and the file's notes are ignored.
   - A move-aside of a malformed store followed by a crash leaves no store and a `.bad` backup.
   - All of these are fine.
5. **Windows rename.** EPERM, EACCES and EBUSY are retried with a fence before each try for the store and design files. The gaps are `.moved` (R6-2) and the lock create (R6-3).
6. **"Project worlds keep move-aside on load."** Not a T3 breach in substance. The ruling and Codex :93 are about designs. A project world is a compile cache: a broken one moved aside and recompiled is the M1 behaviour. Have the coordinator confirm this scope in signoff-decisions.md.
7. **Tests.**
   - Strong overall. Every ruling has named tests, the mutant list is broad, and the interleave test uses real files, a third holder and dead locks.
   - Gaps:
     - Its "reported failed shows nothing" check covers only the `failed-` EIO notes, not notes that failed through lock exhaustion.
     - Its two "processes" share one AsyncLocalStorage. That is safe, since contexts don't cross async chains.
     - In production no second process writes designs, so the model is stronger than reality, which is good.
     - No test covers R6-1.
   - The crash test accepts before or after for the names only. It never checks the db note.

## Round 7 (Opus, f0b6b349)

Verdict: **LAND AFTER FIXES.** Two HIGH and two MEDIUM findings. Each fix is local, but each needs its own named test before landing.

The core design holds up:
- one queue in main per folder;
- op ids on every claim;
- the `#pending` record, settled against `annotationOps`;
- read-only design loads;
- the intent path.

I checked these and found them sound:
- A failed write never wedges the queue, because the tail swallows the error.
- There is no deadlock: the designer always takes `designLock` before the queue.
- `begin` settles leftovers before `annotationOps` is replaced.
- `settle` writes the `.moved` record before the notes file, so a crash between the two leaves the add pending and hidden.
- `visible()` reads the notes file again after the design.
- A save that a newer Termpolis refuses is rolled back.
- Intent answers are single-shot, bound to one transport, and rejected when the host dies.

Every Codex R3 probe has a named test in tests/electron/worldAnnotationsR6.test.ts: :28 at line 60, :50 at 85 and 95, :62 at 115, :78 at 134, and :99 (by design, D6-5) at 161. Opus R6-1 is covered at 176-178.

I agree with Codex R4 (same commit) on its first three Highs and on the adoption Medium, and I confirmed each in the code below.

### Findings

1. **HIGH: start-up recovery runs before the single-instance lock.**
   - Where: index.ts:2858 runs `void worldDesignAnnotations.recover()` at module load. `requestSingleInstanceLock` comes later, at index.ts:4482.
   - Scenario:
     1. Instance A is in the middle of an annotate. `add` has written the pending claim, and the design save has not landed yet.
     2. The user launches Termpolis again.
     3. Instance B's `recover` (annotations.ts:894) finds the op that the design does not yet record, rolls the claim back and writes the file. Then B quits.
     4. A's save records the op, and its `end` finds nothing pending.
   - Result: annotate answers ok, but the note is gone. A queue in one process cannot see a second process.
   - Fix: run `recover` inside the `gotTheLock` branch. Add a test that `recover` is unreachable without the lock.

2. **HIGH: copyRenamed's fast path reads outside the queue.**
   - Where: annotations.ts:879-880. When `visible(key)` shows nothing to copy, the method returns without queueing.
   - Scenario: an add for the old id is still queued behind another write. The rename sees nothing on that id and reports success, and the compile saves the new ids. The add then lands on an id the world no longer has, so the note never shows.
   - Fix: decide inside the queue every time. An empty transaction is cheap.
   - Related: if the host dies after posting the copy intent, main still finishes the copy and the `.moved` record. The stored world then keeps its old ids, now hidden, and the notes vanish until the next compile. The worldClient comment "the write stands" (worldClient.ts:287-294) admits this. The intent caller still gets a failure, which is misleading for an add; a retry dedupes it unless the cap evicted the note in the meantime.

3. **MEDIUM: a nested call joins a transaction based only on `open`, not on the chain it came from.**
   - Where: `serialized`, annotations.ts:205, and `transact`'s `current(key)` join.
   - Scenario: under Node 24's AsyncContextFrame, work started inside a transaction inherits its context: a timer, a `void` promise, or an event emitted from JS. If that work writes while the transaction is open, it joins and runs concurrently with it. A rollback of the outer transaction then takes back an add that had already answered ok. Codex R4 reproduced this.
   - I found no production trigger today, because Electron's native emits run in the root context. It is one refactor away, and nothing documents it.
   - Fix: give each queued run a token and join only when the caller's token matches, or exit the ALS context (`writing.exit`) wherever a background task starts.

4. **MEDIUM: adoption's failure path writes outside the queue.**
   - Where: annotations.ts:428-433. The catch calls `keepPending(pendingFile, ...)` after `serialized` has rejected, and the `later` list it writes was read before the queue.
   - Scenario: two opens adopt the same key at once (say a Git Bash and a Windows spelling of one root), or one adopts while a later queued adoption runs. Their `.adopt-pending` writes race, and a key's back-off or "this folder's" mark can be lost. This is the R6-6 class, which D6-6 says is gone. It affects metadata only.
   - Fix: put the catch's write inside its own `serialized` call, and read `later` inside the queue.

5. **LOW: the kill test does not exercise the production path.**
   - Where: annotationsKill.child.ts.
   - The writer wraps each intent in an extra `store.transact` and posts the answer inside it. In production, `add` opens its own transaction and worldClient answers after it ends.
   - The design change is a synthetic `designChange`, not the designer's annotate under `designLock`.
   - Missing paths: copyRenamed intents, adoption, and a second process starting while a write is in flight. Finding 1 would have shown up there.
   - The kills themselves are real: random SIGKILLs to the writer and to 30% of hosts, including early ones. The invariants are checked exactly: items, b1, b2, title, and an empty pending list.

6. **NIT: a design save that lands and then throws keeps the note, but the answer is DESIGN_SAVE_FAILED.** The test at worldAnnotationsSettle:124 makes this deliberate. It should be documented as accepted.

7. **NIT: a pre-R6 build drops `#pending` on its first write and shows pending claims as final.** It is a downgrade-only risk; mention it in the release notes.

8. **NIT: a rollback puts evicted claims back at the front of the list.** An older moved copy therefore changes its position in the card's order.

## Round 8 (Opus, 47b7b411)

**Verdict: LAND AFTER FIXES.**

How I checked: I read the f0b6b349..47b7b411 diff against the D7-1 to D7-8 rulings. I ran the DSN unit files from a git-archive extract (11 files, 534 passed) and the 200-seed kill test (passed in 173 s). I also wrote one probe, which failed and is finding 1.

The rulings:
- **D7-1 met.** transact, recover and adopt all refuse until armed. startAnnotationWrites is called only in the gotTheLock branch (index.ts:4490), and the recover at module load is gone.
- **D7-2 met.** There is no AsyncLocalStorage or executionAsyncId in the world code. Nesting happens only through the `txOf` handle.
- **D7-3 met, except finding 1.** The copy has op ids. Its commit point is the `.moved` `#ops`. A rollback drops the applied mark, and overflow stays hidden on the old id.
- **D7-4 met, except finding 4.**
- **D7-6 met.**
- **D7-7 met:**
  - The writer is `startAnnotationWrites`, `answerAnnotationIntent` and the real designer, with no wrapper.
  - The test covers rename copies, adoption of `p0`, and a second launch.
  - Commit points go into an fsynced log before the rename.
  - EPIPE is handled.
  - SEEDS = 200.
- **D7-5 partly met. See findings 2 and 3.**
  - Answers are bound to `current === tr`, and a close rejects what is waiting.
  - Retries do NOT reuse the op id. worldClient.ts:667 mints `randomUUID()` per `annotate` call, so a second user attempt is a new op. Duplicates are then caught only by value dedupe (D4-6), not by intent idempotency.
  - Minting the id in main rather than the host is an acceptable reading of the ruling: main is the caller that retries.

Findings:

1. **MEDIUM: hidden notes under a reused id use up a copy's room, and the renamed part's notes vanish.**
   - Where: annotations.ts:627. `room` counts every claim under `to`, including claims the record hides because `to` was itself renamed away.
   - Scenario (probe, red): 20 notes on `a`, then a rename `a→b`. Add 3 notes on `x`, then a rename `x→a`. `list()` shows `a: 0` and `x: 0`, so all 3 notes disappear from view.
   - Fix: count only shown claims, or drop the hidden claims under `to` as the copy lands.

2. **MEDIUM: a note that landed can still be reported failed (D7-5).**
   - (a) worldClient.ts:681-682: after `settleOp` says `applied`, a failed `call('get')` throws WORLD_READ_FAILED. This happens when the host is still busy after a timeout, or a fresh host fails to start.
   - (b) worldHost.ts:1318-1319: `list()` or `store.save(merged)` can throw after `add` has landed. The error is not HOST_STOPPED, so no status check runs and the caller sees a failure.
   - Fix: on `applied`, answer from the notes main already holds, or return a success that does not depend on `get`. In the host, report the add once it lands, and treat the world save as best effort.

3. **LOW-MEDIUM: if `settleOp` throws, the op is never refused** (worldClient.ts:675-677).
   - The original HOST_STOPPED error is rethrown with the op still open, so a late intent from a host still running can land after the failure was reported.
   - Fix: refuse the op in memory (a `#refused` mark main keeps until restart), even when the write fails.

4. **LOW: `visible()` reads the `.moved` file twice** (annotations.ts:749-750).
   - `landed` (committedOps) and `record` (readMoved) are separate reads. If a copy's record write lands between them, `list()` treats the copy as rolled back while the record already hides the old id, so the note shows nowhere for one read.
   - Fix: take both from a single read.

5. **LOW: the "ends only after all handed work finishes" rule can hang, and it is not written down** (annotations.ts:822, 848-871).
   - A handle-less `transact`, `reading` or `settleOp` call made inside a transaction now waits on its own folder queue forever. Under R6 it would have joined.
   - A joined promise that never settles wedges the folder, because `settled` also runs on the failure path.
   - Two parallel calls with the same handle (Promise.all) race on one file (`joining`), or on another file through two concurrent `run`s.
   - No production path does any of this today: designer calls are sequential and all pass `tx`.
   - Fix: document the rule at transact, and add a debug assertion or test that a handle-less call from inside a running transaction rejects instead of queueing.

6. **LOW: adoption ignores the alias file's `#pending`** (annotations.ts:314-326, readAlias via cleanFile).
   - A half-done copy in an alias file would be adopted as final.
   - This build never writes alias keys, so it only affects files from older builds.

7. **NIT (known carry):** a copy intent that main completes after its host died leaves the stored world on the old ids, so the notes stay hidden until the next compile.

## Round 9 (Opus, f99b3589) — LAND AFTER FIXES

How I checked: I read `git diff 47b7b411 f99b3589` in full, along with the tip copies of annotations.ts, worldClient.ts, worldHost.ts, designer.ts, WorldView.tsx, the R8 and kill tests, vitest.config.ts, test.yml and release.yml. I also ran two probes: an esbuild bundle of the tip `src/` running in a scratch directory with NODE_ENV=production.

**Fixed (verified):**
- R8-1, R8-2 (host and main), R8-3, R8-5 and R8-6.
- R8-4 is only partly fixed. See M1.
- Codex R5's four findings:
  - Calls made with the same handle run one at a time (onChain).
  - Work handed to a transaction no longer deadlocks.
  - The status is durable.
  - Adoption settles first (`begin(old, undefined, true)`).

**D8-1:**
- These calls all throw TX_ENDED after their handle ends: add, transact, addMissing, copyRenamed, listStrict and reading.
- `guarded` refuses a write once its handle or root has ended, and records the write in `root.writes`.
- `end` waits for those writes, so no write lands after the root ends.
- Callers checked: designer.ts passes `tx` one call after another; ipc.ts and worldGatewayTransport.ts; WorldView handles `data: null` (:1068 and :1080).

**D8-2:**
- Every exit of settleOp is covered: settle throws, the fence write fails, refused, and applied.
- worldClient.annotate turns a throw or a refusal into WORLD_SAVE_FAILED.
- A late intent is stopped twice: the add's begin fences it, and `answered` then refuses it.
- The in-memory fence holds across restarts:
  - The utilityProcess host cannot outlive main.
  - A host restart keeps main's map.
  - A restart of main loses the map, but it also loses every host that could still send the intent.
- The host answers success with a logged warning when list or save fails after the add landed (worldHost ~:1318-1336). That is correct, because the add is the commit.

**D8-3:**
- capShown, capStored and copyInto's room all count only shown notes.
- Adoption copies only shownClaims.
- visible() reads `.moved` once, except on the early-return path (M1).

### High

**H1. The kill test runs in the blocking CI unit suite, where it will time out or flake, and it does not clean up after a timeout.** (tests/electron/annotationsKill.process.test.ts:34-36, :317 and afterAll; vitest.config.ts project "main" includes `tests/electron/**`; .github/workflows/test.yml:190-195 runs `npx vitest run [--coverage] --retry=2` on windows, macos and ubuntu, with no `timeout-minutes` on the unit job; release.yml calls test.yml.)
- Scenario:
  - On this 22-thread laptop the test took 211 s on its own, and it hit its 600 s limit twice in full-suite runs.
  - CI runners have 3-4 vCPUs, `AT_ONCE` is floored at 4, Windows also runs v8 coverage, and the test runs in parallel with the other test files. 200 seeds of fork, kill and host children will often go past 600 s.
  - When vitest times out a test, it does not stop the test body. The `while (next < SEEDS)` workers keep forking writers and hosts.
  - `--retry=2` then starts a second 200-seed run beside the orphaned one, doubling the load. That makes a second timeout likely, and a pass on retry would be a flake.
  - afterAll then calls `rmSync(root)` while orphaned children still hold files: EBUSY on Windows, or unhandled rejections from the orphan's seed runs. Vitest reports those as errors even after a pass.
  - The test has never run on CI. Soaks covered only e2e, and batch/dsn has no runs.
- Fix:
  1. Exclude `**/*.process.test.ts` from the default "main" project.
  2. Run the test in its own CI step or job, alone: no `--retry`, coverage off, and its own `timeout-minutes` (for example 20).
  3. Base `AT_ONCE` on `availableParallelism()` with no floor of 4 (for example `max(2, cpus - 1)`).
  4. Add a deadline and an abort. Track every child, stop scheduling new seeds once the budget runs out (fail with the seeds reached), and in afterAll SIGKILL every live child and await their `exit` before `rmSync`.
  5. Optionally, set the budget from per-seed time measured on the first N seeds.

### Medium

**M1. R8-4 is not fixed when the notes file has no pending entry: a note vanishes for one read.** (annotations.ts:804-808: the early return uses a notes file read *before* the record.)
- Scenario:
  1. list('k') reads the notes file. It holds no pending entry because the copy has not started.
  2. copyRenamed('k', {old: 'new'}) writes the pending copy, then the record with moved[old] and the op.
  3. list() reads that record.
  4. `old` is hidden and the stale file has no `new`, so the note shows nowhere.
- Reproduced at the tip: a reader whose `.moved` read triggers a full copyRenamed returns `{}`, and a fresh list returns `{new: [kept]}`.
- The R8-4 test passes only because its file already holds a pending entry.
- Host and main reads take no lock, so the pane or the agent can show the note as missing.
- Fix: read the record first and then the file on every path (or re-read the file when the record lists ops that the file does not have), and add this ordering as a test.

**M2. A nested call that reuses the outer handle wedges the folder queue for every project, permanently.** (annotations.ts:947 onChain, :985-989 transact.)
- Scenario: `a.transact('k', async (tx) => { await a.transact('k', async () => { await a.add('k', 'b', c, { tx }) }, tx) })`.
- The inner `add` queues on the outer owner's chain. That chain is waiting for the nested call, which is waiting for the add.
- Reproduced at the tip (production mode): the outer call is still hung after 3 s, and an `add` on a *different* project in the same folder is also hung.
- SELF_WAIT does not catch this, because it only checks calls made without a handle. The docs do not warn against it.
- No current caller does this: designer passes `tx` one call after another. But it is a silent whole-folder deadlock with no guard.
- Fix: ALS already holds the current Tx. When a call arrives on an owner whose chain is busy and the caller's context is a nested Tx of that owner, reject with a clear error. Or document the rule and add a test that it rejects.

### Low

**L1. `reading`, and listStrict on another file, ignore the handle's chain.** (annotations.ts:1064-1068 and :1051-1053.)
- `Promise.all([store.load(key, { tx }), store.save(doc, { tx })])` reads the design before the save queued on the chain lands.
- That breaks D8-1's rule that calls with one handle run one at a time, and the D7-4 ordering.
- Fix: route both through `onChain(owner, ...)`.

**L2. AsyncLocalStorage still wraps every transaction in production.** (annotations.ts:928 `context.run`.)
- D7-2 removed ALS. It is now only a diagnostic, so gate it on `devChecks()`.
- In dev, the 1 s SELF_WAIT check can also flag a legitimate fire-and-forget call made without a handle while a transaction is slow (Defender rename retries).

**L3. add's wasMoved path writes the applied mark before the record.** (annotations.ts:~1100, then `writeRecord` at :1107.)
- Scenario: the record write fails after the mark lands, and the host timed out.
- settleOp then answers `applied`, so the user sees success, but the note stays hidden under the moved id.
- Fix: write the record first, or write the mark only after the record.

**L4 (pre-existing). Adoption judges visibility with the lenient `readMoved`.** (annotations.ts:1240; carryMoved :514/:516; readMoved :471 has `.catch(() => null)` and no retry.)
- Scenario: Defender holds `.moved` while adoption reads it. The read counts as empty, so hidden claims are copied as shown and the record is not carried.
- The hidden notes come back permanently under the new key.
- Fix: a strict read (retryLocked, and reject so adoption retries).

**NIT.** settleOp before writes are armed adds no fence. This is harmless: every write is refused until armed.

Verdict: LAND AFTER FIXES. H1 is the blocking item for the release bar, because the kill test as placed will redden or flake CI. Fix M1 and M2 with tests in the same round. The Lows can go in the same round or be ruled as carries.

## Round 10 (Opus, 9604cbc5) — HOLD

Scope: `git diff f99b3589 9604cbc5` (the R9 delta) against the D9-1..D9-7 ruling, plus the Process tests run at the pushed sha. Read-only. No vitest was run locally. CI evidence comes from GitHub run 46289888785 ("Process tests", workflow from the batch push).

### H1. The kill test is red on all three OSes at 9604cbc5, and it no longer tests the op path (blocks D9-7)
- Evidence: run 46289888785 failed on ubuntu, windows and macos. Only `annotationsKill.process.test.ts` fails, and it fails deterministically at seed 0 (and at 1 and 2). Every acknowledged op is reported `acknowledged op ... did not survive` (annotationsKill.process.test.ts:307), and `the project shows X, the landed ops make []` (:324). The data did land: for example s0l1c0-1 shows in c after the b->c copy. The oracle cannot see it.
- Cause: R9 changed `annotationClient` (annotations.ts:1916, 1923, 1927) to send an id only when the caller passes `opts.op` (`idOf`). R8 defaulted it with `opts?.op ?? randomUUID()`. The child's host calls `notes.add(KILL_PROJECT, item, ...)` and `notes.copyRenamed(KILL_PROJECT, copy)` without an op (annotationsKill.child.ts:192), so no intent carries an id. Nothing is remembered in `#applied`. The oracle reads `#applied` by `intent.id`, and `watchCommits` logs only `#applied` ids, so it sees no op land and replays an empty list.
- Consequences: (1) D9-7 says the process tests must pass on CI at the pushed sha before landing. They do not. (2) A green rerun from simply restoring a child-side default would still not prove D9-2. A child-generated `nextAnnotationOp()` id belongs to another session and would be refused (D9-2), and a random UUID is an un-sequenced id, which is a different path from production's. As written, the kill test exercises no op id, no applied marker and no fence. That is the very path D9-1 and D9-2 exist for.
- Fix class (harness): issue op ids the way production does. Main (worldClient) issues them in the writer's session and the host forwards them. In the harness, the writer process must issue the id, either through a request it answers or by stamping each intent on receipt. Record the issued id in the intent log so the oracle can key `#applied` and the commit order on it. Add an assertion that at least one op per seed is in `#applied`, so an id-less harness can never pass vacuously again. Then rerun Process tests at the new sha and get green on all three OSes.

### L1. worldClient annotate issues an op it never settles on the design/no-store rethrow (D9-2 bounded memory)
- worldClient.ts:675 `const op = nextAnnotationOp()` runs before `if (!store || key.startsWith('design:')) throw err` (:680). On that path the op is neither sent nor settled, so the session's watermark stops at it for good. `settleTracked` then keeps every later settled id above it in `settledOps`, and the set grows by one per op for the rest of the session. The leak is small per op and needs that error path, but D9-2 promises bounded memory and that promise does not hold as written.
- Fix class: issue the op after that check, or `settleTracked(op, 'refused')` (through a store call) before rethrowing. Add a unit test that the watermark advances past a design-key failure.

### L2. worldStore load ignores the handle, and the design save is guarded but not chained (D9-3b/c structural, not literal)
- worldStore.ts `load: (projectKey) => load(projectKey)` drops `opts.tx`. `save` runs through `tx.write` (guarded and registered) but does not join the handle's chain. designer.ts:324 and :338 pass `{ tx }`, so the work is correct today only because `work` awaits each call in turn. A future `Promise.all` of a load and a note inside one transaction would not be ordered by the handle. The R9 static listing covers annotation-store calls only.
- Fix class: route `load`/`save` that carry `tx` through the handle's chain (`onChain`). If that is not done, rule it an accepted limit and add these two calls to the static listing so a parallel use is caught.

### L3. Unit job and coverage gate not run at this sha
- Tests (unit and coverage) runs only on main and on PRs, so nothing ran it at 9604cbc5. R9 moves five `*.process.test.*` files out of the `main` project and out of the coverage run. The global thresholds (lines 97 / functions 96, no per-file) are unproven without them.
- Fix class: dispatch the Tests workflow (or open the PR) on the fix sha, and get the unit and coverage jobs green before landing.

### L4. Leftover temp dirs
- Earlier rounds left `dsn-r9-*` (2) and `dsn-r9f` (1) dirs in the OS temp folder, plus many `dsn-r8`/`dsn-r7` dirs. They are housekeeping only. Have the fault tests' `afterAll` remove them, or remove them by hand.

### Mutants
- #3 ("text === notes can't hold before the record write lands"): equivalent. Before the record lands, the file holds the prior text, which differs from `notes`. The equal cases return early: `sameNotes && !asked` and `answered()`. Otherwise either the staged text differs from `notes` or the move backup is missing. No test can tell the mutant apart.
- #36 ("visibleClaims filters only the keys in away, and away never holds mine"): equivalent. The dedupe branch runs only when `!wasMoved`, so `away` never contains the current key.

### Per-rule notes
- D9-1 (applied marker last, read-back on failure): met. The order is staged notes, then record, then final notes. On failure the read-back gives landed -> applied, staged match -> rollBack, other -> refused, unreadable -> doubt. The R9 fault tests hit each boundary for add, eviction, re-add into a full item and rename.
- D9-2 (session sequence, watermark, other sessions refused): met in the store (`trackedStatus`, `settleTracked`, `settleOp`). Two caveats: L1, and H1's harness, which never sends an id.
- D9-3 (per-handle lifetime and chain, SELF_WAIT through ALS): met for annotation-store calls. `endWriter` checking only `root.open` for a child tx is deliberate. ALS stays on in production per the ruling. L2 covers the store load and save.
- D9-4 (reads in the queue, moved record first, unreadable = error): met. `snapshot` reads `readMovedText` before notes, and `listStrict` and `reading` are read-only scopes.
- D9-5 (one visibleClaims helper behind every decision, static test): met. The static listing holds it.
- D9-6 (every load merges the notes store; adoption writes its record of keys first): met. `withNotes` merges. worldAdoption calls `recordAdoptionIntent` before upsert and remove, and stops if that call fails. Each step is fault-tested.
- D9-7 (kill test in its own CI job with a global deadline): the job is wired (process-tests.yml, 3 OSes, 30 min, `ANNOTATIONS_KILL_BUDGET_MS`, no retry), and the main project excludes `*.process.test.*`. Not met: the job is red at the sha (H1).
- R9 M1, M2, L1, L3 and L4 from Round 9 are fixed.

Verdict: HOLD. The release gate is red at the pushed sha. Until the harness sends writer-issued op ids, a green kill test would prove nothing about D9-1 and D9-2. Fix H1, rerun Process tests and the Tests unit and coverage jobs green at the new sha (L3), and fix L1 with a test. L2 can be fixed or ruled an accepted limit. L4 is housekeeping.

## Round 11 (Opus, 134177f9) — LAND AFTER FIXES

Read-only review of `git diff 9604cbc5..134177f9`. Nothing was run on the laptop, and the CI runs at 134177f9 could not be read (the GitHub API was rate-limited). L3 therefore stays open until Process tests and the Tests unit and coverage jobs are seen green at the sha. Both BLOCKING findings break D10-2 ("the snapshot is never a source of notes; legacy notes are imported once, then dropped"). I traced both line by line, and Codex Round 8 found them independently.

**BLOCKING**
- B1 annotations.ts:1994-2012: a failed legacy import loses snapshot-only notes for good. The path: `loadMerged` → `importLegacy` catches the addMissing failure (a notes file that cannot be read, or EPERM/EBUSY), does not add the key to `imported`, and returns the doc. A host compile (worldHost.ts:1263) then gets `previous`, `statusKept` (compile.ts:1093) keeps only compiled claims, `saveCompiled`, and `saveProject` strips every note. On the next load `snapshotNotes` is `{}`, so the "tried again at the next load" promise in the code is false. The R10Cov test at :58 retries with no save in between, so it misses this. Fix: until the key has imported, `saveProject` must keep the replaced file's legacy notes, or refuse to strip them. Pin it with a failing import, then a save, then a reload that shows the note.
- B2 worldGatewayTransport.ts:293-302 with annotations.ts:1770: an agent can send `"Seen in code"`, state observed, with file evidence and no excerpt. `isCompiledClaim` accepts it, so `saveProject` keeps it, `statusKept` carries it and `mergeAnnotations` shows it with an empty store. The note outlives eviction forever. Fix: the gateway (or cleanClaim) refuses that exact shape, or marks agent evidence. Pin it with a test.

**IMPORTANT**
- I1: the D10-5 bound holds only for ops that are open. An op left in doubt whose file is never visited again pins the watermark, and every later settlement stays tracked (Codex R8 MED :459). Bound or expire doubt for files nobody visits.

**NIT / follow-up (RL-2)**
- N1 annotations.ts:1027: `onFile` and `doubtOps` compare paths case-sensitively while queue ids are case-folded. No failing path found.
- N2: an op's applied marker ages out after 512 later ops, and settleOp then answers refused for a note that shows (Codex R8 MED :1586). This is the D9 cap limit. Document it.
- N3: Codex R8 MED :1002, an alias store's handle used before canonicalisation. Not re-traced here. It needs a probe.

**Rules checked:** R10 H1 is met. The child issues ids, a held last life makes sure every seed lands at least one id, and old-id refusal, retry and dedupe are asserted with counters. R10 L1 is met (worldClient.test 600-refusal bound). L2 is met (worldStore `run`/`write` chain, R10 test :176). L4 is met (sandbox `rm` in finally). D10-1, D10-3, D10-4, D10-6 and D10-8 are each pinned by a behavioural test that fails without the fix. The worldFirstMap and CI-late harness changes only inject a local notes store, because no main answers in those tests (fe71704b). They hide no failure.

Verdict: LAND AFTER FIXES. Fix B1 and B2 with tests, then show CI green at the new sha.

## Round 12 (Opus, 053b2671) — LAND AFTER FIXES

Scope: the R11 fixes (`git diff 134177f9 053b2671`, 2 commits, 7 files, +338/-68), read against the whole package (`4ce12a1e..053b2671`). I read red run 46337246066 from its log. That run was 51d6ba13 (134177f9 plus the R11 tests only) on windows-latest. When this was written, the 3-OS runs at 053b2671 were still queued, so no green run has been seen:
- Tests 46347149970
- Process tests 46347144903
- Unit run 46347144652

### BLOCKING

None. Each finding below either has no path traced to wrong output or lost data (RL-1/RL-2), or is a gap in a test gate rather than a failure in the product.

### IMPORTANT

**R12-1. The D10-7 static check for `listStrict` and `reading` no longer tests anything** (tests/electron/worldAnnotationsR9Static.test.ts:183-185).
- The check slices each body from `'    ${name}: '` to the next `'\n    },'`.
- R11 wrapped both methods in `known(handle, ...)`. They now close with `'    }),'` (annotations.ts:1516 and :1523), so that pattern no longer matches.
- Each slice therefore runs on through `add`, `addMissing` and `copyRenamed`, up to `'    },'` at about :1606. That span always contains `transact(` or `run(`.
- Failure scenario:
  - `listStrict` is changed to `queued(read)` for a call that has a handle, dropping `onChain`.
  - That brings back the D9-3b self-deadlock, but the check stays green.
  - The N3 behavioural test covers only the alias-store path, so nothing else catches it.
- Fix:
  - End the slice at `'\n    }),\n'`, or take the property's AST node, as the re-pointed D11-3 check does at :265.
  - Assert that the body is non-empty and does not contain the next method's name (for example `'    add: '`), so a later reshape fails closed.

### NIT

- **N12-1. A notes import that always fails now stops every compiled save of that world** (annotations.ts:2028-2063, `saveProject` → `importLegacy(..., strict = true)`).
  - When addMissing fails every time for one key, every compiled save of that project is rejected. That happens for a notes file that is unreadable, malformed or from a newer version.
  - worldHost.ts:958 `saveCompiled` then rejects every compile.
  - Failing closed is right here, since it beats losing notes. But the only symptom is a world that never updates.
  - Fix: log once per key with the reason, or report a lasting import failure through `refuse(...)`, so it shows up where store refusals already do.
- **N12-2. Two internal paths still clean notes with `cleanClaim`, not `cleanNote`:**
  - `addInto` (:1468), used by `addMissing` and by `listStrict`'s `missing`;
  - the `'import'` intent (:2134-2149), which passes the host's `byItem` to `addMissing`.

  Today neither is reachable with a compiled-shape note. The only producer, `snapshotNotes` (:1978), filters compiled claims out, and legacy notes come through `cleanFile`. Fix, as defence in depth: use `cleanNote` in `addInto`, so a compiled-shape note that arrives by import is dropped the way a direct add refuses it.
- **N12-3. A stale comment** (annotations.ts:1801-1806) still says a note of a compiled claim's shape is stored and then filtered out. B2 now refuses it at the door. Reword the comment to match `COMPILED_NOTE_MESSAGE`.
- **N12-4. `pendingOps` has no cap** (:400-420).
  - This predates R11. The set is cleared when a transaction ends or a later one settles.
  - A settle that failed on a file nobody visits again leaves its id in the set until restart. Each entry is a short string, so this is noise, not a real leak.
  - Fix: give it the same 256 bound and evict-to-file rule as `doubtOps`.
- **N12-5. The N1 test runs only on win32, but folding applies on win32 and darwin** (`CASE_FOLDS`, per D10-6). Fix: gate the test on `CASE_FOLDS.has(process.platform)`, so a case-insensitive macOS volume is covered too.

### Checked and fine

- **B1** (`saveProject` imports first):
  - A failed move rejects that save, and the next load or save retries it.
  - The retry is idempotent: `addMissing` returns early once `stored.migrated` is set, and :1576 sets it in the same commit as the notes.
  - A `store.load` that throws also rejects the save.
  - A newer version's file is never written: `saveNow` keeps the `newerOnDisk` and shadow path, and `importLegacy` writes only the notes file.
  - The cost is one extra world load per key per host process (the `imported` set).
- **B2** (compiled-shape notes refused). Every entry point agents and users reach is closed:
  - the gateway, worldGatewayTransport.ts:303, after trimming and before both the design and project branches;
  - the store's add, :1525-1526, which also covers `answerAnnotationIntent`;
  - the designer, designer.ts:454, which returns `DESIGN_SAVE_FAILED` and writes nothing;
  - IPC, ipc.ts:343/348, which routes to the designer or the client;
  - the client, worldClient.ts:661-718, whose fallback `addClaim(cleanClaim(...))` is for display only;
  - the host, worldHost.ts:1325-1360, whose add is an intent and so meets the store's refusal.

  Two more points hold:
  - Design keys still drop stored claims (`withoutNotes`, `stripNotes`, `withoutStored`), so the compiled shape matters only for project keys.
  - A file-evidence excerpt is still allowed (gateway test). `cleanClaim` strips excerpts only from test evidence, so a note can never take the test-status shape.
- **I1** (op tracking is bounded):
  - The `unsettledOps` Set replaces the watermark, so nothing later is pinned behind one unsettled id.
  - `MAX_DOUBT_OPS = 256`. `holdDoubt` evicts the oldest doubt from both `doubtOps` and `unsettledOps`, and the evicted op is then answered from its file: applied if the file says so, otherwise refused.
  - `settleTracked` clears doubt, pending and unsettled together.
  - `refusedOther` grows only for ids that belong to no session.
  - The one behaviour change is correct: an id of this session that was never issued now answers refused instead of open.
- **N2**:
  - `madeBy` (:902-906) answers applied while any claim, shown or hidden, `carries(op)`, even after the 512-mark cap has aged the applied mark out.
  - `appliedIn` still excludes pending ops, and `answered` (:1499) uses `madeBy`.
  - That the aging drops only dedupe is still documented at :166-169.
- **N3**:
  - `known(handle, call)` waits for `idReady` only when the handle is this module's (`ownerOf.has`) and the folder id is still undefined. It never waits on an unknown or foreign handle.
  - `known` wraps `transact`, `listStrict`, `reading` and `add`. `addMissing` and `copyRenamed` go through `transact`.
  - `onFile` now also requires `onFolder`, so an alias store's handle matches by canonical folder.
- **N1**:
  - `fileIdOf(folder, file)` is the canonical folder joined to the folded basename. Basenames are sha256 hex, so folding them is harmless.
  - The ids that `holdDoubt` records (commit :1276) and that `begin` compares (:1331) now agree across folder spellings.
- **D11-3**:
  - The re-pointed anchor (R9Static :265) slices from `'    add: (key, itemId, claim, opts = {}) => known('` to `'\n    }),\n'`.
  - The slice ends at the add's own close (:1567), so the body is the add only.
  - A missing anchor yields an empty body, so the check fails closed.
- **The red run failed for the right reasons** (46337246066). All 10 behavioural tests in worldAnnotationsR11.test.ts, plus the worldDesigner B2 test, failed on the expected assertion:
  - B1: the note was stripped (`undefined` vs `['legacy']`), and the save resolved instead of rejecting.
  - B2: the store's add resolved, and the gateway returned `ok:true`.
  - I1: 600 > 1, 1201 > 601, and 300 > 256.
  - N2: `refused`, where `applied` was expected.
  - N3: `blocked`, where `held` was expected.
  - N1: the doubt remained (2015 was not below 2015).
  - Designer: no `DesignFailure` was thrown.

  The 12th change, the static re-point, was a test fix, and suite 46337248782 failed only on that check. The tests share module state, but each measures against its own `before` baseline, so test order does not mask a failure.
- **Regressions**: none found in product code.
  - `withAnnotations` has two users, index.ts:2854 (designs) and worldHost.ts:1581 (projects). Both pick up the B1 import-first save.
  - The only compiled-save caller (worldHost.ts:958) already propagates a rejection.

Verdict: LAND AFTER FIXES.
1. Fix R12-1: end the `listStrict`/`reading` chain check at each method's own close, and make it fail on an empty body.
2. Show Tests, Process tests and the Unit run green on all three OSes at the new sha. None of the 053b2671 runs had finished at the time of writing.
3. The NITs can go to the follow-ups file.
